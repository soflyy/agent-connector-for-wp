<?php
/**
 * Compatibility with Breakdance and Oxygen releases older than 3.1 / 6.3.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\Support;

defined( 'ABSPATH' ) || exit;

/**
 * Lists the builder's tools on the MCP server for Breakdance before 3.1 and
 * Oxygen before 6.3.
 *
 * Those releases add their tools to the adapter's default server through the
 * `mcp_adapter_default_server_config` filter, but only when the adapter's
 * classes already exist while the builder's own files load. That held while
 * Agent Connector bundled the adapter (it loads first and brought the classes
 * with it). The adapter is now a plugin of its own, and WordPress loads
 * `mcp-adapter` after `breakdance` and `oxygen`, so their check fails and an
 * agent sees only the adapter's three built-in tools.
 *
 * Breakdance 3.1 and Oxygen 6.3 attach the filter unconditionally. For older
 * releases, attach their own callback for them. Both builders name it
 * `breakdance_mcp_default_server_config`.
 */
final class BuilderCompat {

	/**
	 * The builders' own callback for the default server's config.
	 */
	private const CALLBACK = 'breakdance_mcp_default_server_config';

	/**
	 * Must run once every plugin has loaded and before the default server is
	 * created on `mcp_adapter_init`.
	 */
	public function register(): void {
		if ( ! function_exists( self::CALLBACK ) ) {
			return;
		}

		// Already attached: a fixed release, or the adapter happened to load first.
		if ( false !== has_filter( 'mcp_adapter_default_server_config', self::CALLBACK ) ) {
			return;
		}

		add_filter( 'mcp_adapter_default_server_config', self::CALLBACK );
	}
}
