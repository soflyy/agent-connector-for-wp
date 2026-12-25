<?php
/**
 * Computes the MCP endpoint and the server name agents connect with.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\Support;

defined( 'ABSPATH' ) || exit;

/**
 * Knows where the MCP server lives and what agents call it.
 *
 * Agent Connector reuses the MCP Adapter's *default* server rather than
 * registering its own. Its abilities (all flagged mcp.public=true) are surfaced
 * there automatically, reachable through the adapter's discover/execute tools.
 *
 * OAuth path (the default): an OAuth-capable client is given only
 * {@see self::endpoint_url()} and self-discovers auth via this site's
 * .well-known metadata, self-registers, and prompts an administrator to approve.
 * No application password and no local proxy are involved. See src/OAuth/Server.php
 * and the Connect page's OAuth flow (admin/src/pages/Connect.jsx::buildOAuth).
 *
 * Application-password path: the agent sends the operator's WordPress
 * application password as a Basic auth header, straight to the same endpoint.
 * The Connect page builds each agent's config in the browser (see
 * admin/src/passwordServers.js and admin/src/mcpb.js). It offers both methods
 * side by side: OAuth is preselected, except on local environments, where the
 * application password leads and OAuth is flagged as possibly not working
 * (hosted agents can't reach a local site to complete the flow; agents running
 * on the same machine usually can).
 */
final class Connection {

	/**
	 * Fallback client name when the site name can't be slugified.
	 */
	public const CLIENT_NAME = 'wordpress-agent-connector-for-wp';

	private const SERVER_NAME_MAX = 32;

	/**
	 * The MCP server name agents use to label this server.
	 *
	 * Derived from the site name (slugified) so each connected site gets a
	 * recognizable, distinct entry. Falls back to CLIENT_NAME when the site
	 * name is empty or slugifies to nothing (e.g. non-Latin titles).
	 */
	public static function server_name(): string {
		$title = (string) get_bloginfo( 'name' );
		$parts = preg_split( '/\s+[-|:\x{2013}\x{2014}\x{00B7}]\s+/u', $title, 2 );
		$title = ( is_array( $parts ) && '' !== trim( $parts[0] ) ) ? $parts[0] : $title;

		$base = (string) preg_replace( '/%[0-9a-f]{2}/', '', sanitize_title( $title ) );
		$base = trim( (string) preg_replace( '/[^a-z0-9]+/', '-', $base ), '-' );

		$name = '' !== $base ? self::truncate_slug( $base, self::SERVER_NAME_MAX - 3 ) . '-wp' : self::CLIENT_NAME;

		return (string) apply_filters( 'agent_connector_for_wp_server_name', $name );
	}

	private static function truncate_slug( string $slug, int $max ): string {
		if ( strlen( $slug ) <= $max ) {
			return $slug;
		}

		$cut  = substr( $slug, 0, $max );
		$last = strrpos( $cut, '-' );

		if ( false !== $last && $last >= (int) ( $max / 2 ) ) {
			$cut = substr( $cut, 0, $last );
		}

		return rtrim( $cut, '-' );
	}

	/**
	 * The MCP Adapter default server's REST namespace and route.
	 *
	 * These mirror WP\MCP\Servers\DefaultServerFactory's defaults. If the
	 * default server is relocated via the adapter's filters, override the final
	 * URL with the 'agent_connector_for_wp_mcp_endpoint_url' filter below.
	 */
	private const DEFAULT_NAMESPACE = 'mcp';
	private const DEFAULT_ROUTE     = 'mcp-adapter-default-server';

	/**
	 * Absolute URL of the MCP (Streamable HTTP) endpoint.
	 */
	public static function endpoint_url(): string {
		$url = rest_url( self::DEFAULT_NAMESPACE . '/' . self::DEFAULT_ROUTE );

		/**
		 * Filters the MCP endpoint URL advertised on the Connect page.
		 *
		 * Override this if you have relocated the MCP Adapter default server via
		 * the 'mcp_adapter_default_server_config' filter.
		 *
		 * @param string $url The default server endpoint URL.
		 */
		return (string) apply_filters( 'agent_connector_for_wp_mcp_endpoint_url', $url );
	}
}
