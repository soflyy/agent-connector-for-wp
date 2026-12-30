<?php
/**
 * Small, dependency-free helpers shared across services.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\Support;

defined( 'ABSPATH' ) || exit;

final class Helpers {

	// @github-build-start
	// Path and output helpers for the GitHub-only shell, PHP-eval and file
	// abilities.
	/**
	 * Resolve a caller-supplied path. Relative paths are resolved against
	 * ABSPATH; absolute paths are taken as-is. No sandboxing is applied
	 * (by design) — this just normalizes separators.
	 */
	public static function resolve_path( string $path ): string {
		$path = trim( $path );
		if ( '' === $path ) {
			return $path;
		}
		// Absolute (unix or windows) paths pass through unchanged.
		if ( '/' === $path[0] || preg_match( '#^[A-Za-z]:[\\\\/]#', $path ) ) {
			return $path;
		}
		return rtrim( ABSPATH, '/\\' ) . '/' . ltrim( $path, '/\\' );
	}

	/**
	 * Coerce a byte string into something safe to embed in a JSON response.
	 *
	 * Valid UTF-8 is returned untouched. Anything else is reported as base64
	 * so binary data round-trips losslessly instead of corrupting the payload.
	 *
	 * @return array{encoding:string,data:string} 'utf8' or 'base64'.
	 */
	public static function encode_output( string $bytes ): array {
		if ( '' === $bytes || self::is_valid_utf8( $bytes ) ) {
			return array(
				'encoding' => 'utf8',
				'data'     => $bytes,
			);
		}
		return array(
			'encoding' => 'base64',
			'data'     => base64_encode( $bytes ),
		);
	}

	public static function is_valid_utf8( string $bytes ): bool {
		// preg with /u fails fast on invalid sequences; mb_check_encoding is the
		// authoritative check when mbstring is present.
		if ( function_exists( 'mb_check_encoding' ) ) {
			return mb_check_encoding( $bytes, 'UTF-8' );
		}
		return (bool) preg_match( '//u', $bytes );
	}

	/**
	 * Truncate to a byte budget, returning the (possibly shortened) string and
	 * whether truncation occurred.
	 *
	 * @return array{0:string,1:bool}
	 */
	public static function truncate_bytes( string $bytes, int $max ): array {
		if ( strlen( $bytes ) <= $max ) {
			return array( $bytes, false );
		}
		return array( substr( $bytes, 0, $max ), true );
	}
	// @github-build-end

	/**
	 * Current client IP for the audit trail and the Connections screen.
	 *
	 * Only REMOTE_ADDR, the address the connection came from. Forwarding
	 * headers (X-Forwarded-For and the like) are set by whoever sends the
	 * request, so trusting them would let the holder of a stolen token write
	 * any address into the one field that could give them away. A site behind
	 * a reverse proxy or CDN, where REMOTE_ADDR is the proxy, can supply the
	 * real address with the `agent_connector_for_wp_client_ip` filter.
	 */
	public static function client_ip(): string {
		$ip = isset( $_SERVER['REMOTE_ADDR'] ) ? sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ) ) : '';

		/**
		 * Filters the client IP recorded for MCP requests.
		 *
		 * Use this behind a trusted reverse proxy to read the header that
		 * proxy sets. Never return a client-supplied header on a site that is
		 * reachable directly.
		 *
		 * @param string $ip REMOTE_ADDR, or '' when unknown.
		 */
		return (string) apply_filters( 'agent_connector_for_wp_client_ip', $ip );
	}
}
