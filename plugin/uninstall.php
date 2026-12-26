<?php
/**
 * Uninstall: remove the OAuth server's data.
 *
 * Runs when the plugin is deleted from the Plugins screen. Drops the OAuth
 * tables (registered clients, authorization codes, access and refresh token
 * hashes) and the OAuth transients, so no credential record outlives the
 * plugin and comes back to life if it is installed again later.
 *
 * Settings and the MCP event log are left alone.
 *
 * @package AgentConnectorForWp
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

/**
 * Whether the plugin's other build is still installed.
 *
 * The GitHub build (agent-connector-for-wp/) and the wordpress.org build
 * (agent-connector/) share these tables, and a site moving from one to the
 * other deletes the old copy while the new one is in use. Its tokens must
 * survive that.
 */
function agent_connector_for_wp_other_build_installed(): bool {
	$this_slug = basename( __DIR__ );

	foreach ( array( 'agent-connector', 'agent-connector-for-wp' ) as $slug ) {
		if ( $slug !== $this_slug && file_exists( WP_PLUGIN_DIR . '/' . $slug . '/agent-connector-for-wp.php' ) ) {
			return true;
		}
	}

	return false;
}

/**
 * Remove the OAuth data of the current site.
 */
function agent_connector_for_wp_uninstall_oauth_data(): void {
	global $wpdb;

	// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching, WordPress.DB.DirectDatabaseQuery.SchemaChange -- Intentional DDL and cleanup on uninstall.
	foreach ( array( 'acfw_oauth_tokens', 'acfw_oauth_codes', 'acfw_oauth_clients' ) as $table ) {
		$wpdb->query( $wpdb->prepare( 'DROP TABLE IF EXISTS %i', $wpdb->prefix . $table ) );
	}

	// Cached client metadata documents and pending consent requests.
	$wpdb->query(
		$wpdb->prepare(
			"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s OR option_name LIKE %s",
			$wpdb->esc_like( '_transient_acfw_oauth_' ) . '%',
			$wpdb->esc_like( '_transient_timeout_acfw_oauth_' ) . '%'
		)
	);
	// phpcs:enable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching, WordPress.DB.DirectDatabaseQuery.SchemaChange

	delete_option( 'agent_connector_for_wp_oauth_schema_version' );
}

if ( ! agent_connector_for_wp_other_build_installed() ) {
	if ( is_multisite() ) {
		foreach ( get_sites( array( 'fields' => 'ids', 'number' => 0 ) ) as $agent_connector_for_wp_site_id ) {
			switch_to_blog( (int) $agent_connector_for_wp_site_id );
			agent_connector_for_wp_uninstall_oauth_data();
			restore_current_blog();
		}
	} else {
		agent_connector_for_wp_uninstall_oauth_data();
	}
}
