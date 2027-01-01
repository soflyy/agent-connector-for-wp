<?php
/**
 * Installs the MCP Adapter plugin for the GitHub build.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\GitHub\Services;

use AgentConnectorForWp\Services\CompanionPlugins;
use AgentConnectorForWp\Support\McpAdapterPlugin;

defined( 'ABSPATH' ) || exit;

/**
 * WordPress won't activate a plugin whose `Requires Plugins` dependency is
 * missing, and never installs one itself. So the GitHub build ships without
 * the header (bin/build-plugin-zip.sh strips it) and installs MCP Adapter from
 * wordpress.org here (unless file changes are disallowed), then activates it:
 *
 * - on activation;
 * - from a one-off cron job, once per Agent Connector version, for sites that
 *   updated in place from a release up to 1.33, which bundled the adapter.
 *
 * If that fails, Admin\McpAdapterNotice tells the operator what to do.
 *
 * GitHub build only: wordpress.org plugins may not install other plugins on
 * their own.
 */
final class McpAdapterInstaller {

	/**
	 * Cron hook that runs the install.
	 */
	public const HOOK = 'agent_connector_for_wp_install_mcp_adapter';

	/**
	 * Site option recording the last attempt: the Agent Connector version it
	 * ran under, and its outcome.
	 */
	private const ATTEMPT_OPTION = 'agent_connector_for_wp_mcp_adapter_install';

	/**
	 * Result recorded while an attempt runs. Still there if it died.
	 */
	private const RESULT_STARTED = 'started';

	/**
	 * Hook the cron job, and schedule it when the adapter is missing. Call
	 * from plugins_loaded, once every active plugin has been included, and only
	 * while Agent Connector is on: a job scheduled before it was switched off
	 * then finds no callback and does nothing.
	 */
	public function register(): void {
		add_action( self::HOOK, array( self::class, 'run' ) );

		if ( ! self::is_due() || wp_next_scheduled( self::HOOK ) ) {
			return;
		}
		wp_schedule_single_event( time(), self::HOOK );
	}

	/**
	 * Activation hook. Retries after a failed attempt, but not after one that
	 * died: repeating a fatal here would make the plugin impossible to activate.
	 *
	 * @param bool $network_wide Whether Agent Connector is being network-activated.
	 */
	public static function on_activation( $network_wide = false ): void {
		if ( ! McpAdapterPlugin::is_loaded() && self::RESULT_STARTED !== self::last_result() ) {
			self::attempt( is_multisite() && (bool) $network_wide );
		}
	}

	/**
	 * Cron callback.
	 */
	public static function run(): void {
		if ( ! self::is_due() ) {
			return;
		}

		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		self::attempt( is_multisite() && is_plugin_active_for_network( plugin_basename( AGENT_CONNECTOR_FOR_WP_FILE ) ) );
	}

	private static function attempt( bool $network_wide ): void {
		// Record the attempt before making it, so a fatal partway through can't
		// turn into a retry on every cron run.
		self::record( self::RESULT_STARTED );

		$result = self::install_and_activate( $network_wide );
		self::record( is_wp_error( $result ) ? $result->get_error_message() : 'activated' );
	}

	private static function record( string $result ): void {
		update_site_option(
			self::ATTEMPT_OPTION,
			array(
				'version' => AGENT_CONNECTOR_FOR_WP_VERSION,
				'result'  => $result,
			)
		);
	}

	/**
	 * Whether the adapter is missing and this version hasn't tried yet. An
	 * adapter that's loaded but too old is left to the notice.
	 */
	private static function is_due(): bool {
		return ! McpAdapterPlugin::is_loaded() && null === self::last_result();
	}

	/**
	 * Result of this version's attempt, or null when it hasn't made one.
	 */
	private static function last_result(): ?string {
		$attempt = get_site_option( self::ATTEMPT_OPTION );
		if ( ! is_array( $attempt ) || AGENT_CONNECTOR_FOR_WP_VERSION !== ( $attempt['version'] ?? null ) ) {
			return null;
		}

		return (string) ( $attempt['result'] ?? '' );
	}

	/**
	 * @return true|\WP_Error
	 */
	private static function install_and_activate( bool $network_wide ) {
		$file = CompanionPlugins::mcp_adapter_file();

		if ( null === $file ) {
			if ( ! wp_is_file_mod_allowed( self::HOOK ) ) {
				return new \WP_Error( 'file_mods_disallowed', 'File changes are disallowed on this site.' );
			}

			require_once ABSPATH . 'wp-admin/includes/file.php';
			require_once ABSPATH . 'wp-admin/includes/misc.php';
			require_once ABSPATH . 'wp-admin/includes/plugin-install.php';
			require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';

			$api = plugins_api(
				'plugin_information',
				array(
					'slug'   => CompanionPlugins::MCP_ADAPTER_SLUG,
					'fields' => array( 'sections' => false ),
				)
			);
			if ( is_wp_error( $api ) ) {
				return $api;
			}

			// The Ajax skin collects errors instead of printing them, and returns
			// false instead of printing a credentials form when the filesystem
			// isn't directly writable. Plugin_Upgrader::install() returns null
			// for most failures, so the skin is where the reason is.
			$skin     = new \WP_Ajax_Upgrader_Skin();
			$upgrader = new \Plugin_Upgrader( $skin );
			ob_start();
			$installed = $upgrader->install( $api->download_link );
			ob_end_clean();

			if ( is_wp_error( $installed ) ) {
				return $installed;
			}
			if ( is_wp_error( $skin->result ) ) {
				return $skin->result;
			}
			if ( $skin->get_errors()->has_errors() ) {
				return $skin->get_errors();
			}
			if ( true !== $installed ) {
				return new \WP_Error( 'install_failed', 'MCP Adapter could not be installed. The plugins folder may not be writable without FTP credentials.' );
			}

			$file = $upgrader->plugin_info();
			if ( ! $file ) {
				return new \WP_Error( 'install_failed', 'MCP Adapter was installed, but its plugin file was not found.' );
			}
		}

		$active = activate_plugin( $file, '', $network_wide );

		return is_wp_error( $active ) ? $active : true;
	}
}
