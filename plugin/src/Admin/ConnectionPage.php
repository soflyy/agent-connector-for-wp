<?php
/**
 * The "Connection" admin screen — React SPA mount point.
 *
 * The screen itself is a React application built from plugin/admin/. This PHP
 * file registers the menu, enqueues the built assets, and passes the initial
 * page state as window.AgentConnectorForWpAdmin so the app boots without a
 * round-trip REST call.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\Admin;

use AgentConnectorForWp\Support\ApplicationPasswords;
use AgentConnectorForWp\Support\Config;
use AgentConnectorForWp\Support\Connection;
use AgentConnectorForWp\Support\McpAdapterPlugin;
use AgentConnectorForWp\UniversalAbilities\Registrar;

defined( 'ABSPATH' ) || exit;

final class ConnectionPage {

	public const MENU_SLUG = 'agent-connector-for-wp';

	/** Page hook suffix, captured at registration so assets load only here. */
	private string $hook_suffix = '';

	public function register(): void {
		add_action( 'admin_menu', array( $this, 'register_menu' ) );
		add_action( 'admin_enqueue_scripts', array( $this, 'enqueue_assets' ) );
	}

	/**
	 * Whether this request is the embeddable Connect wizard
	 * (admin.php?page=agent-connector-for-wp&embed=1), loaded by another
	 * plugin's setup wizard in a same-origin iframe. Embedded, the page drops
	 * the wp-admin chrome (menu, admin bar, notices) and the app renders only
	 * the Connect flow, reporting progress to the host via postMessage — see
	 * admin/src/embed.js for the events.
	 */
	public static function is_embed(): bool {
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- Read-only display flag.
		return isset( $_GET['page'], $_GET['embed'] ) && self::MENU_SLUG === $_GET['page'] && '1' === $_GET['embed'];
	}

	/** URL of the embeddable Connect wizard. */
	public static function embed_url(): string {
		return admin_url( 'admin.php?page=' . self::MENU_SLUG . '&embed=1' );
	}

	public function register_menu(): void {
		// The same people abilities run for (super admins): the screens change
		// what agents can do and show what they sent and received.
		if ( ! Config::has_admin_access() ) {
			return;
		}

		$this->hook_suffix = (string) add_menu_page(
			__( 'Agent Connector', 'agent-connector' ),
			__( 'Agent Connector', 'agent-connector' ),
			Config::CAP,
			self::MENU_SLUG,
			array( $this, 'render_page' ),
			// Filled shapes only: WordPress colors SVG menu icons by rewriting their
			// fill attributes (wp-admin svg-painter), so a stroke-drawn icon shows up
			// filled in and in the wrong color.
			'data:image/svg+xml;base64,' . base64_encode( '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path fill="black" fill-rule="evenodd" d="M6 2a1 1 0 0 1 2 0v4h4V2a1 1 0 0 1 2 0v4h2a1 1 0 0 1 1 1v3a5 5 0 0 1-5 5h-1v3a1 1 0 0 1-2 0v-3H8a5 5 0 0 1-5-5V7a1 1 0 0 1 1-1h2V2zM5 8v2a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3V8H5z"/></svg>' ), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode
			81
		);

		add_submenu_page(
			self::MENU_SLUG,
			__( 'Agent Connector: Connection', 'agent-connector' ),
			__( 'Connection', 'agent-connector' ),
			Config::CAP,
			self::MENU_SLUG,
			array( $this, 'render_page' )
		);
	}

	public function enqueue_assets( string $hook ): void {
		if ( $hook !== $this->hook_suffix ) {
			return;
		}

		$build_dir = AGENT_CONNECTOR_FOR_WP_DIR . 'admin/build/assets/';
		$js_file   = $build_dir . 'index.js';
		$css_file  = $build_dir . 'index.css';

		if ( ! file_exists( $js_file ) ) {
			return;
		}

		$version = AGENT_CONNECTOR_FOR_WP_VERSION . '.' . filemtime( $js_file );

		// React comes from WordPress core: the bundle maps react, react-dom and
		// react/jsx-runtime to these handles' globals instead of bundling them.
		wp_enqueue_script(
			'agent-connector-for-wp-admin',
			plugins_url( 'admin/build/assets/index.js', AGENT_CONNECTOR_FOR_WP_FILE ),
			array( 'react', 'react-dom', 'react-jsx-runtime' ),
			$version,
			true
		);

		if ( file_exists( $css_file ) ) {
			wp_enqueue_style(
				'agent-connector-for-wp-admin',
				plugins_url( 'admin/build/assets/index.css', AGENT_CONNECTOR_FOR_WP_FILE ),
				array(),
				$version
			);
		}

		$user      = wp_get_current_user();
		$pw_reason = ApplicationPasswords::unavailable_reason( $user instanceof \WP_User ? $user : null );

		wp_localize_script(
			'agent-connector-for-wp-admin',
			'AgentConnectorForWpAdmin',
			array(
				'restUrl'               => rest_url( 'agent-connector-for-wp/v1/' ),
				'restNonce'             => wp_create_nonce( 'wp_rest' ),
				'adminUrl'              => admin_url(),
				'enabled'               => Config::is_enabled(),
				'active'                => Config::can_boot(),
				'prodBlocked'           => Config::is_blocked_by_production(),
				'mcpDebug'              => Config::mcp_debug_enabled(),
				'oauthTransportAllowed' => Config::oauth_transport_allowed(),
				'blockProduction'       => Config::block_production_enabled(),
				'domainLockEnabled'     => Config::domain_lock_enabled(),
				'hideProdWarning'       => Config::production_warning_hidden(),
				'isNonProd'             => Config::is_non_production_env(),
				'lockedHost'            => Config::locked_host(),
				'declaredHost'          => Config::declared_host(),
				/**
				 * Filters the environment type the Connect app sees. 'local'
				 * makes the application password the default method. Lets a
				 * host's setup wizard exercise the local-site flow in development.
				 *
				 * @param string $env_type wp_get_environment_type(), or 'unknown'.
				 */
				'envType'               => (string) apply_filters( 'agent_connector_for_wp_connect_environment_type', function_exists( 'wp_get_environment_type' ) ? wp_get_environment_type() : 'unknown' ),
				'serverUrl'             => Connection::endpoint_url(),
				'serverName'            => Connection::server_name(),
				'siteName'              => (string) get_bloginfo( 'name' ),
				'siteIcon'              => (string) get_site_icon_url( 512 ),
				'assetsUrl'             => plugins_url( 'assets/', AGENT_CONNECTOR_FOR_WP_FILE ),
				'username'              => $user instanceof \WP_User ? $user->user_login : '',
				'pwAvailable'           => null === $pw_reason,
				'pwUnavailableReason'   => $pw_reason['type'] ?? null,
				'pwUnavailablePlugin'   => $pw_reason['plugin'] ?? null,
				'universalAbilities'    => Config::universal_abilities_enabled(),
				'universalAbilitiesSummary' => Registrar::summary(),
				'mcpAdapterStatus'      => McpAdapterPlugin::status(),
				'showGsBanner'          => ! get_user_meta( get_current_user_id(), 'ac4wp_gs_banner_dismissed', true ),
				'embed'                 => self::is_embed(),
			)
		);

		if ( self::is_embed() ) {
			$this->strip_admin_chrome();
		}

		// Let the React app know which WordPress admin body classes to add.
		add_filter(
			'admin_body_class',
			static function ( string $classes ): string {
				return "$classes acfw-app-page";
			}
		);

		// Hide the WP admin footer and remove default content-area padding on our page.
		add_action(
			'admin_head',
			static function (): void {
				echo '<style>
					.acfw-app-page #wpfooter { display: none !important; }
					/* #f9fafb is Tailwind gray-50 — the app root uses bg-gray-50,
					   so matching it here keeps the seam invisible wherever the
					   app does not fill the content area. */
					.acfw-app-page #wpcontent { padding-left: 0 !important; background: #f9fafb; }
					.acfw-app-page #wpbody-content { padding-bottom: 0 !important; }
				</style>';
			}
		);
	}

	public function render_page(): void {
		if ( ! Config::has_admin_access() ) {
			return;
		}
		echo '<div id="agent-connector-for-wp-app"></div>';
	}

	/**
	 * Embed mode: hide the admin menu, admin bar and footer, and drop every
	 * admin notice, so the iframe shows nothing but the Connect app.
	 */
	private function strip_admin_chrome(): void {
		add_filter(
			'admin_body_class',
			static function ( string $classes ): string {
				return "$classes acfw-embed";
			}
		);

		add_action(
			'in_admin_header',
			static function (): void {
				remove_all_actions( 'admin_notices' );
				remove_all_actions( 'all_admin_notices' );
				remove_all_actions( 'network_admin_notices' );
				remove_all_actions( 'user_admin_notices' );
			},
			PHP_INT_MAX
		);

		add_action(
			'admin_head',
			static function (): void {
				echo '<style>
					html.wp-toolbar { padding-top: 0 !important; }
					.acfw-embed #wpadminbar,
					.acfw-embed #adminmenumain,
					.acfw-embed #screen-meta,
					.acfw-embed #screen-meta-links { display: none !important; }
					.acfw-embed #wpcontent { margin-left: 0 !important; }
					.acfw-embed #wpbody-content { padding-bottom: 0 !important; }
					html, .acfw-embed { background: #f9fafb; }
				</style>';
			}
		);
	}
}
