<?php
/**
 * Plugin Name:       Agent Connector
 * Plugin URI:        https://github.com/soflyy/agent-connector-for-wp
 * Description:       Connect AI agents to your WordPress site over MCP. Runs the WordPress MCP server, exposes abilities registered by your plugins to connected agents, and optionally audit-logs every call — with optional protections (production blocking, domain lock) under Settings → Protection.
 * Version:           2.0.0
 * Requires at least: 7.0
 * Requires PHP:      8.1
 * Requires Plugins:  mcp-adapter
 * Author:            Soflyy
 * Author URI:        https://github.com/soflyy
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       agent-connector
 *
 * Agents connected through this plugin can act with the full capability of a
 * super admin (and, with Universal Abilities switched on, work directly with
 * the server).
 * That is the product, not an accident — the operator installed it to give an
 * agent that access. The UI is responsible for making sure they understand:
 * a site-wide warning notice renders on production environments until
 * explicitly dismissed, and opt-in protections (production blocking, domain
 * lock) live under Settings → Protection. Ability execution is always
 * restricted to super admins (see Support\Governance) — that gate is not
 * configurable.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp;

defined( 'ABSPATH' ) || exit;

/**
 * Only one copy of Agent Connector may run.
 *
 * The GitHub build lives in agent-connector-for-wp/ and the wordpress.org build
 * in agent-connector/, so WordPress treats them as two plugins and lets both be
 * active (typically while a site moves from one to the other). Running both
 * would register every route, menu and ability twice, so the copy that loads
 * second stands down and asks an administrator to deactivate one of them.
 */
if ( defined( 'AGENT_CONNECTOR_FOR_WP_FILE' ) ) {
	$agent_connector_for_wp_duplicate = array(
		'running'  => plugin_basename( AGENT_CONNECTOR_FOR_WP_FILE ),
		'inactive' => plugin_basename( __FILE__ ),
	);
	$agent_connector_for_wp_notice    = static function () use ( $agent_connector_for_wp_duplicate ): void {
		if ( ! current_user_can( 'activate_plugins' ) ) {
			return;
		}
		printf(
			'<div class="notice notice-error"><p>%s</p></div>',
			esc_html(
				sprintf(
					/* translators: 1: plugin path of the running copy, 2: plugin path of the inactive copy. */
					__( 'Two copies of Agent Connector are active: %1$s and %2$s. Only %1$s is running. Deactivate one of them on the Plugins screen.', 'agent-connector' ),
					$agent_connector_for_wp_duplicate['running'],
					$agent_connector_for_wp_duplicate['inactive']
				)
			)
		);
	};
	add_action( 'admin_notices', $agent_connector_for_wp_notice );
	add_action( 'network_admin_notices', $agent_connector_for_wp_notice );
	unset( $agent_connector_for_wp_duplicate, $agent_connector_for_wp_notice );
	return;
}

define( 'AGENT_CONNECTOR_FOR_WP_VERSION', '2.0.0' );
define( 'AGENT_CONNECTOR_FOR_WP_FILE', __FILE__ );
define( 'AGENT_CONNECTOR_FOR_WP_DIR', plugin_dir_path( __FILE__ ) );

/**
 * Load Composer dependencies.
 *
 * vendor/ holds only this plugin's own PSR-4 map and its Composer dependencies.
 * The MCP server itself comes from the canonical "MCP Adapter" plugin, declared
 * in the `Requires Plugins` header above: it used to be bundled here via
 * Composer and the Jetpack Autoloader, but the adapter project has deprecated
 * that (see https://github.com/WordPress/mcp-adapter/pull/288) because two
 * copies of the library on one site fatal or silently shadow each other.
 * WordPress enforces the dependency — it will not activate this plugin without
 * MCP Adapter, and offers to install it from wordpress.org.
 */
$agent_connector_for_wp_autoloader = AGENT_CONNECTOR_FOR_WP_DIR . 'vendor/autoload.php';
$agent_connector_for_wp_has_vendor = is_readable( $agent_connector_for_wp_autoloader );
if ( $agent_connector_for_wp_has_vendor ) {
	require_once $agent_connector_for_wp_autoloader;
}
unset( $agent_connector_for_wp_autoloader );

/**
 * Minimal PSR-4 fallback autoloader for the AgentConnectorForWp\ namespace, rooted at
 * src/.
 *
 * Registered only when the Composer autoloader is absent (e.g. a source checkout
 * where `composer install` has not been run). When vendor/ is present the
 * Composer autoloader already maps the AgentConnectorForWp\ namespace, and registering
 * a second loader here would re-require the class files and trigger a "Cannot
 * declare class … already in use" fatal.
 */
if ( ! $agent_connector_for_wp_has_vendor ) {
	spl_autoload_register(
		static function ( string $class ): void {
			$prefix = __NAMESPACE__ . '\\';
			if ( 0 !== strpos( $class, $prefix ) ) {
				return;
			}
			$relative = substr( $class, strlen( $prefix ) );
			$path     = AGENT_CONNECTOR_FOR_WP_DIR . 'src/' . str_replace( '\\', '/', $relative ) . '.php';
			if ( is_readable( $path ) ) {
				require $path;
			}
		}
	);
}
unset( $agent_connector_for_wp_has_vendor );

/**
 * Load the public ability-registration API (plain functions, global namespace).
 *
 * This is a functions file, not a PSR-4 class, so it is required explicitly
 * rather than autoloaded. It is loaded unconditionally and early so any plugin
 * can call agent_connector_for_wp_register_ability() the moment this plugin's
 * file has run, regardless of the enable gates below — the
 * gates still decide whether the MCP server actually exposes anything.
 */
require_once AGENT_CONNECTOR_FOR_WP_DIR . 'src/api.php';

/**
 * Activation: switch the plugin on and pin the domain lock to the current host
 * (enforcement of the lock stays off until the operator opts in under
 * Settings → Protection). See Support\Config::activate().
 */
register_activation_hook( __FILE__, array( Support\Config::class, 'activate' ) );

// @github-build-start
// GitHub build: also install MCP Adapter. See GitHub\Services\McpAdapterInstaller.
register_activation_hook( __FILE__, array( GitHub\Services\McpAdapterInstaller::class, 'on_activation' ) );
// @github-build-end

/**
 * Boot the plugin once WordPress is loaded.
 *
 * On by default: activating the plugin is the opt-in. Optional protections
 * (production blocking, domain lock) can still hold it back — see
 * Support\Config::can_boot().
 */
add_action(
	'plugins_loaded',
	static function (): void {
		// Hand over from the old standalone Universal Abilities plugin, if it's
		// still active: deactivate it and switch the built-in abilities on.
		UniversalAbilities\LegacyPlugin::maybe_take_over();

		// The Connection screen is always available — even while held back by a
		// protection — because it's where the operator manages those settings.
		if ( is_admin() ) {
			( new Admin\ConnectionPage() )->register();
			// Site-wide warning on every wp-admin page while running on a
			// production environment, until explicitly dismissed.
			( new Admin\ProductionNotice() )->register();
			// One-time notice after the hand-over from the old standalone
			// Universal Abilities plugin.
			( new UniversalAbilities\LegacyPlugin() )->register();
			// Site-wide error while the MCP Adapter plugin is missing, inactive
			// or too old — without it there is no MCP server at all.
			( new Admin\McpAdapterNotice() )->register();
		}

		// REST API: settings, reconnect, connection generation.
		add_action(
			'rest_api_init',
			static function (): void {
				( new Rest\SettingsController() )->register_routes();
			}
		);

		if ( ! Support\Config::can_boot() ) {
			// Disabled, or held back by the opt-in production protection. The
			// operator chose this state, so no global nag — the plugin's own
			// screens (Header badge, Connect page) explain why it's inactive.
			return;
		}

		// @github-build-start
		// Sites that updated from a release which bundled the MCP Adapter
		// library have no adapter now: install and activate the plugin.
		// GitHub build only. See GitHub\Services\McpAdapterInstaller. Only
		// while the plugin is on: switched off, it installs nothing.
		( new GitHub\Services\McpAdapterInstaller() )->register();
		// @github-build-end

		// @github-build-start
		// Auto-load AI-written PHP "plugins" from the sandbox directory, with
		// crash recovery (safe mode) so a fatal in generated code can't take the
		// site down. GitHub build only. See GitHub\Services\SandboxLoader. Only
		// while Universal Abilities are on (they're what write those files), so
		// switching them off also stops agent-written code.
		if ( Support\Config::universal_abilities_enabled() ) {
			( new GitHub\Services\SandboxLoader() )->run();
		}
		// @github-build-end

		// The built-in Universal Abilities, when switched on in Settings.
		if ( Support\Config::universal_abilities_enabled() ) {
			( new UniversalAbilities\Registrar() )->register();
		}

		/**
		 * Wire into the MCP Adapter plugin.
		 *
		 * This plugin's first job is to expose the abilities other plugins
		 * registered over MCP. The server that does that belongs to the
		 * canonical "MCP Adapter" plugin, which boots itself while its own
		 * main file loads; by `plugins_loaded` its classes are either there or
		 * they are not.
		 *
		 * The `Requires Plugins` header keeps this plugin from being activated
		 * without the adapter, but a site that updated from a release which
		 * still bundled the adapter can end up active with it missing. So make
		 * the availability check the adapter's installation guide asks
		 * dependents to make (class + WP_MCP_VERSION floor, see
		 * Support\McpAdapterPlugin): when it fails, everything that touches
		 * adapter classes is skipped so the site keeps working, and
		 * Admin\McpAdapterNotice tells the operator how to fix it.
		 */
		if ( Support\McpAdapterPlugin::is_ready() ) {
			// The MCP Adapter plugin boots itself, so this is a no-op there
			// (instance() is an idempotent singleton). It matters when the
			// classes came from another plugin that bundles the adapter as a
			// library without booting it: without this call nothing would
			// start the server, and /mcp would 404 with no notice. When that
			// library copy is 0.7+ it logs its own "loaded as a bundled
			// dependency" deprecation, which is accurate and left alone.
			\WP\MCP\Core\McpAdapter::instance();

			// Log MCP traffic to a dedicated table and expose the "MCP
			// Events" admin page. Attaches its handler to the adapter's
			// default server via the mcp_adapter_default_server_config
			// filter, so it must register before the server is created on
			// mcp_adapter_init.
			( new Observability\Observability() )->register();

			// Breakdance before 3.1 and Oxygen before 6.3 only add their tools
			// to the default server when the adapter loaded before they did,
			// which a separate adapter plugin never does. Attach their filter
			// for them. See Support\BuilderCompat.
			( new Support\BuilderCompat() )->register();
		}

		// Security backstop: force our auth + domain-lock + audit onto EVERY
		// ability the MCP server will expose (mcp.public), no matter who
		// registered it — including raw third-party registrations that ship
		// their own (or no) permission callback. Hooks the core
		// wp_register_ability_args filter; see Support\Governance.
		Support\Governance::register();

		// Remember the latest authenticated MCP request (any auth method) so a
		// setup wizard — ours or another plugin's — can confirm an agent has
		// actually connected. See Support\ConnectionActivity.
		Support\ConnectionActivity::register();

		// OAuth 2.1 authorization server: lets MCP clients (e.g. claude.ai
		// remote connectors) authenticate directly over Streamable HTTP with
		// Bearer tokens — discovery (.well-known), dynamic client registration,
		// admin-only consent, PKCE code exchange, refresh rotation, and a
		// Bearer interceptor on the /mcp/ routes. Application passwords
		// (Basic auth) are left to core; the interceptor only engages when
		// it sees a Bearer token, or no valid login at all, where its 401
		// advertises the OAuth flow. Consent is restricted to administrators
		// (Config::has_admin_access) because tokens front root-equivalent
		// abilities. See src/OAuth/Server.php.
		//
		// Gated behind the transport check core applies to Application
		// Passwords (HTTPS or a local environment) — plain HTTP on a public
		// site would put Bearer tokens on the wire in cleartext. Not booting
		// means none of it exists: no discovery, no registration, no consent,
		// and previously issued tokens stop authenticating; the
		// application-password path is unaffected.
		if ( Support\Config::oauth_transport_allowed() ) {
			OAuth\Server::init();
		}

		// Other plugins register abilities through src/api.php and are governed
		// above, like the built-in Universal Abilities.
	}
);

// @github-build-start
/**
 * GitHub self-updater.
 *
 * Present only in the GitHub build (the GitHub Release asset); the wordpress.org
 * build leaves this file out and gets its updates from wordpress.org. It is the
 * only difference between the two builds — see bin/build-plugin-zip.sh, which
 * also strips this block (between the @github-build markers) from the
 * wordpress.org build.
 */
if ( is_readable( AGENT_CONNECTOR_FOR_WP_DIR . 'github-updater.php' ) ) {
	require_once AGENT_CONNECTOR_FOR_WP_DIR . 'github-updater.php';
}
// @github-build-end
