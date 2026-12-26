<?php
/**
 * OAuth 2.1 server orchestrator: discovery, routes, client registration, CORS.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\OAuth;

use AgentConnectorForWp\Support\Connection;
use WP_Error;
use WP_REST_Request;
use WP_REST_Response;
use WP_REST_Server;

defined( 'ABSPATH' ) || exit;

/**
 * Wires up the OAuth 2.1 authorization server that lets MCP clients (e.g.
 * claude.ai remote connectors) authenticate against this site directly over
 * Streamable HTTP — no mcp-wordpress-remote proxy or application password
 * required.
 *
 * Clients identify themselves with a Client ID Metadata Document: the
 * client_id is an HTTPS URL serving the client's metadata, fetched on demand
 * by {@see Clients}. Dynamic Client Registration stays available as a
 * fallback for clients that don't support metadata documents yet.
 *
 * Registers:
 *   - /.well-known/oauth-protected-resource and
 *     /.well-known/oauth-authorization-server discovery documents,
 *   - REST routes under `acfw-auth/v1`: /register (DCR fallback, RFC 7591),
 *     /authorize (consent), /token (RFC 6749 §4.1.3), /revoke (RFC 7009),
 *   - CORS handling for the OAuth and MCP endpoints, and
 *   - the Bearer token {@see Interceptor} on MCP requests.
 *
 * All protocol endpoints use `__return_true` as permission_callback because
 * they MUST be publicly reachable per the OAuth 2.1 spec; each endpoint
 * implements its own security controls (see the route registrations below).
 */
final class Server {

	/**
	 * REST namespace for all OAuth endpoints.
	 */
	public const REST_NAMESPACE = 'acfw-auth/v1';

	/**
	 * Scopes this server advertises and understands.
	 *
	 * @var string[]
	 */
	private const SCOPES = array( 'mcp:tools', 'mcp:read', 'mcp:write' );

	/**
	 * Grant types the token endpoint implements.
	 *
	 * @var string[]
	 */
	private const GRANT_TYPES = array( 'authorization_code', 'refresh_token' );

	/**
	 * Default cap on dynamically registered clients that hold no token (see
	 * Db::prune_pending_clients()). Real clients get a token within minutes
	 * of registering, so only a handful are ever pending at once. Filterable
	 * with `agent_connector_for_wp_oauth_max_pending_clients`.
	 */
	private const MAX_PENDING_CLIENTS = 100;

	/**
	 * Limits on the redirect_uris a client may register. Real clients list
	 * one or two short URIs.
	 */
	private const MAX_REDIRECT_URIS       = 10;
	private const MAX_REDIRECT_URI_LENGTH = 2048;

	/**
	 * Bootstrap all OAuth hooks and filters. Call once from the plugin
	 * bootstrap, after the enable/environment gates have passed.
	 */
	public static function init(): void {
		// Tables must exist before any endpoint runs. Priority 0: ahead of the
		// well-known/preflight handlers below on the same hook.
		add_action( 'init', array( Db::class, 'maybe_create' ), 0 );

		// .well-known endpoints — early in init, before WP routing.
		add_action( 'init', array( self::class, 'handle_well_known' ), 1 );

		// CORS preflight (OPTIONS).
		add_action( 'init', array( self::class, 'handle_preflight' ), 1 );

		// Buffer stray output (PHP notices from other plugins) on our routes.
		// Priority 0: rest_api_init fires before the REST server runs its own
		// checks, which is where e.g. the deprecated rest_enabled hook warns.
		add_action( 'rest_api_init', array( self::class, 'buffer_stray_output' ), 0 );

		// REST API route registration.
		add_action( 'rest_api_init', array( self::class, 'register_routes' ) );

		// CORS headers on REST responses.
		add_action( 'rest_api_init', array( self::class, 'add_cors_filters' ) );

		// OAuth-shaped error bodies on our routes.
		add_filter( 'rest_post_dispatch', array( self::class, 'format_oauth_error' ), 10, 3 );

		// Bearer token interceptor for MCP requests.
		Interceptor::init();
	}

	/**
	 * Handle .well-known OAuth discovery requests.
	 */
	public static function handle_well_known(): void {
		if ( ! isset( $_SERVER['REQUEST_URI'] ) ) {
			return;
		}

		$request_uri = sanitize_text_field( wp_unslash( $_SERVER['REQUEST_URI'] ) );
		$request_uri = (string) strtok( $request_uri, '?' );

		// Handle subdirectory installs by stripping the home_url path.
		$home_path = wp_parse_url( home_url(), PHP_URL_PATH );
		$home_path = is_string( $home_path ) ? $home_path : '';
		$relative  = '' !== $home_path ? substr( $request_uri, strlen( $home_path ) ) : $request_uri;

		// Path-aware clients insert the resource (or issuer) path after the
		// well-known segment, e.g. /.well-known/oauth-protected-resource/wp-json/
		// mcp/mcp-adapter-default-server (RFC 9728 §3.1, RFC 8414 §3.1). Answer
		// those too; otherwise they fall through to WordPress, whose canonical
		// redirect sends the client to the homepage HTML.
		$resource_suffix = self::well_known_suffix( $relative, '/.well-known/oauth-protected-resource' );
		if ( null !== $resource_suffix ) {
			self::send_protected_resource_metadata( $resource_suffix );
		}

		if ( null !== self::well_known_suffix( $relative, '/.well-known/oauth-authorization-server' ) ) {
			self::send_authorization_server_metadata();
		}
	}

	/**
	 * The path after a well-known prefix: '' for the prefix itself, the
	 * suffix (without a trailing slash) for a path-aware request, or null
	 * when the path isn't under the prefix at all.
	 */
	private static function well_known_suffix( string $path, string $prefix ): ?string {
		if ( $path === $prefix || $path === $prefix . '/' ) {
			return '';
		}
		if ( 0 !== strpos( $path, $prefix . '/' ) ) {
			return null;
		}
		return untrailingslashit( substr( $path, strlen( $prefix ) ) );
	}

	/**
	 * Send the OAuth protected resource metadata JSON (RFC 9728).
	 *
	 * @param string $path The resource path from a path-aware request, or ''.
	 */
	private static function send_protected_resource_metadata( string $path = '' ): void {
		// For a path-aware request the resource identifier is this origin plus
		// that path, and RFC 9728 §3.3 requires `resource` to match it.
		$resource = home_url();
		if ( '' !== $path ) {
			$parts    = wp_parse_url( home_url() );
			$resource = $parts['scheme'] . '://' . $parts['host'] . ( isset( $parts['port'] ) ? ':' . $parts['port'] : '' ) . $path;
		}

		self::send_cors_headers();
		wp_send_json(
			array(
				'resource'                 => $resource,
				// The display name clients can show before sign-in (RFC 9728 §2);
				// the same name the Connect screen's install links use.
				'resource_name'            => Connection::server_name(),
				'authorization_servers'    => array( home_url() ),
				'bearer_methods_supported' => array( 'header' ),
				'scopes_supported'         => self::SCOPES,
			)
		);
	}

	/**
	 * Send the OAuth authorization server metadata JSON (RFC 8414).
	 */
	private static function send_authorization_server_metadata(): void {
		self::send_cors_headers();
		wp_send_json(
			array(
				'issuer'                                => home_url(),
				'authorization_endpoint'                => rest_url( self::REST_NAMESPACE . '/authorize' ),
				'token_endpoint'                        => rest_url( self::REST_NAMESPACE . '/token' ),
				'registration_endpoint'                 => rest_url( self::REST_NAMESPACE . '/register' ),
				'revocation_endpoint'                   => rest_url( self::REST_NAMESPACE . '/revoke' ),
				'scopes_supported'                      => self::SCOPES,
				'response_types_supported'              => array( 'code' ),
				'grant_types_supported'                 => self::GRANT_TYPES,
				'token_endpoint_auth_methods_supported' => array( 'none', 'client_secret_post' ),
				'code_challenge_methods_supported'      => array( 'S256' ),
				// Clients that support it identify themselves with a metadata
				// document URL and skip registration_endpoint, which remains
				// for those that don't.
				'client_id_metadata_document_supported' => true,
			)
		);
	}

	/**
	 * Register all OAuth REST API routes.
	 *
	 * Every route below is intentionally public (`__return_true`) per the
	 * OAuth 2.1 specification; the security lives inside each handler:
	 *
	 *  - /register : DCR (RFC 7591), the fallback for clients without a
	 *                metadata document — validates client metadata (HTTPS,
	 *                loopback or native-app redirect_uris; supported
	 *                grant_types only) and caps the registrations that never
	 *                received a token (Db::prune_pending_clients).
	 *  - /authorize: consent page — requires a logged-in administrator
	 *                (Config::has_admin_access); verifies a nonce on POST;
	 *                resolves the client (metadata document or registration),
	 *                validates its redirect_uri + PKCE S256; served with
	 *                anti-framing headers.
	 *  - /token    : code exchange — validates code, PKCE verifier, client_id,
	 *                client_secret (confidential clients only), redirect_uri;
	 *                atomically claimed single-use codes; reuse revokes the
	 *                client.
	 *  - /revoke   : RFC 7009 — always 200; the token is proof of possession.
	 */
	public static function register_routes(): void {
		register_rest_route(
			self::REST_NAMESPACE,
			'/register',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( self::class, 'handle_register' ),
				'permission_callback' => '__return_true', // Public per RFC 7591.
			)
		);

		register_rest_route(
			self::REST_NAMESPACE,
			'/authorize',
			array(
				array(
					'methods'             => WP_REST_Server::READABLE,
					'callback'            => array( Authorize::class, 'handle_get' ),
					'permission_callback' => '__return_true', // Admin login enforced in callback.
				),
				array(
					'methods'             => WP_REST_Server::CREATABLE,
					'callback'            => array( Authorize::class, 'handle_post' ),
					'permission_callback' => '__return_true', // Nonce + admin login verified in callback.
				),
			)
		);

		register_rest_route(
			self::REST_NAMESPACE,
			'/token',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( Token::class, 'handle' ),
				'permission_callback' => '__return_true', // Public per RFC 6749.
			)
		);

		register_rest_route(
			self::REST_NAMESPACE,
			'/revoke',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'callback'            => array( Token::class, 'handle_revoke' ),
				'permission_callback' => '__return_true', // Public per RFC 7009.
			)
		);
	}

	/**
	 * Handle Dynamic Client Registration (RFC 7591).
	 *
	 * The fallback for clients that can't identify themselves with a Client ID
	 * Metadata Document (see {@see Clients}); those never call this.
	 *
	 * @param WP_REST_Request $request The incoming REST request.
	 * @return WP_REST_Response|WP_Error
	 */
	public static function handle_register( WP_REST_Request $request ): WP_REST_Response|WP_Error {
		$body = $request->get_json_params();
		$body = is_array( $body ) ? $body : array();

		$client_name    = is_string( $body['client_name'] ?? null ) ? sanitize_text_field( $body['client_name'] ) : '';
		$redirect_uris  = $body['redirect_uris'] ?? array();
		$grant_types    = $body['grant_types'] ?? self::GRANT_TYPES;
		$response_types = $body['response_types'] ?? array( 'code' );
		$auth_method    = sanitize_text_field( (string) ( $body['token_endpoint_auth_method'] ?? 'none' ) );

		if ( '' === $client_name || empty( $redirect_uris ) || ! is_array( $redirect_uris ) ) {
			return new WP_Error(
				'invalid_client_metadata',
				'client_name and redirect_uris are required.',
				array( 'status' => 400 )
			);
		}

		if ( count( $redirect_uris ) > self::MAX_REDIRECT_URIS ) {
			return new WP_Error(
				'invalid_redirect_uri',
				sprintf( 'At most %d redirect_uris may be registered.', self::MAX_REDIRECT_URIS ),
				array( 'status' => 400 )
			);
		}

		// Only the grants this server implements, and authorization_code must
		// be one of them: it is the only way a client gets its first token.
		if ( ! self::is_string_subset( $grant_types, self::GRANT_TYPES ) || ! in_array( 'authorization_code', $grant_types, true ) ) {
			return new WP_Error(
				'invalid_client_metadata',
				'grant_types must include "authorization_code" and may otherwise only contain "refresh_token".',
				array( 'status' => 400 )
			);
		}
		$grant_types = array_values( array_unique( $grant_types ) );

		if ( ! self::is_string_subset( $response_types, array( 'code' ) ) || array() === $response_types ) {
			return new WP_Error(
				'invalid_client_metadata',
				'response_types may only contain "code".',
				array( 'status' => 400 )
			);
		}
		$response_types = array( 'code' );

		foreach ( $redirect_uris as $uri ) {
			if ( ! is_string( $uri ) || strlen( $uri ) > self::MAX_REDIRECT_URI_LENGTH || ! self::is_valid_redirect_uri( $uri ) ) {
				return new WP_Error(
					'invalid_redirect_uri',
					'Each redirect_uri must be an HTTPS URL with a plain ASCII hostname, an http:// loopback address (localhost, 127.0.0.1, [::1]), or a supported native app URI scheme such as cursor://.',
					array( 'status' => 400 )
				);
			}
		}
		// Every URI passed validation, which only accepts values that
		// sanitization leaves unchanged, so they're stored exactly as sent.
		// (Running them through esc_url_raw() again would blank out a
		// native-app scheme such as cursor://.)
		$redirect_uris = array_values( array_map( 'strval', $redirect_uris ) );

		if ( ! in_array( $auth_method, array( 'none', 'client_secret_post' ), true ) ) {
			return new WP_Error(
				'invalid_client_metadata',
				'token_endpoint_auth_method must be "none" or "client_secret_post".',
				array( 'status' => 400 )
			);
		}

		// Public endpoint: keep the never-authorized registrations bounded
		// before adding one more.
		Db::prune_pending_clients( self::max_pending_clients() );

		$client = Db::insert_client(
			array(
				'client_name'                => mb_substr( $client_name, 0, 255 ),
				'redirect_uris'              => $redirect_uris,
				'grant_types'                => $grant_types,
				'token_endpoint_auth_method' => $auth_method,
			)
		);

		if ( false === $client ) {
			return new WP_Error( 'server_error', 'Could not register client.', array( 'status' => 500 ) );
		}

		$response_data = array(
			'client_id'                  => $client['client_id'],
			'client_name'                => $client['client_name'],
			'redirect_uris'              => $client['redirect_uris'],
			'grant_types'                => $client['grant_types'],
			'response_types'             => $response_types,
			'token_endpoint_auth_method' => $client['token_endpoint_auth_method'],
		);

		if ( ! empty( $client['client_secret'] ) ) {
			$response_data['client_secret'] = $client['client_secret'];
		}

		return new WP_REST_Response( $response_data, 201 );
	}

	/**
	 * Most dynamically registered clients without a token to keep.
	 */
	private static function max_pending_clients(): int {
		return max( 1, (int) apply_filters( 'agent_connector_for_wp_oauth_max_pending_clients', self::MAX_PENDING_CLIENTS ) );
	}

	/**
	 * Whether $values is a list of strings drawn from $allowed.
	 *
	 * @param mixed    $values  Client-supplied metadata value.
	 * @param string[] $allowed Accepted values.
	 */
	private static function is_string_subset( $values, array $allowed ): bool {
		if ( ! is_array( $values ) || ! array_is_list( $values ) ) {
			return false;
		}

		foreach ( $values as $value ) {
			if ( ! is_string( $value ) || ! in_array( $value, $allowed, true ) ) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Schemes a redirect_uri may never use, even as a native-app scheme: ones a
	 * browser would execute or resolve locally instead of handing to an app.
	 */
	private const BLOCKED_REDIRECT_SCHEMES = array( 'javascript', 'data', 'vbscript', 'file', 'blob', 'about', 'filesystem', 'view-source', 'ftp', 'ws', 'wss' );

	/**
	 * Native-app schemes a redirect_uri may use, besides reverse-domain ones
	 * (see is_native_redirect_scheme()). Extend with the
	 * `agent_connector_for_wp_oauth_redirect_schemes` filter.
	 *
	 * An allowlist rather than "anything not blocked": the authorize endpoint
	 * sends the browser to this URI, and an operating system registers plenty
	 * of schemes that act on a link without being an MCP client (search-ms:,
	 * ms-msdt:, tel:, ...). Public registration must not turn this site into a
	 * launcher for those.
	 *
	 * @var string[]
	 */
	private const NATIVE_REDIRECT_SCHEMES = array( 'cursor', 'vscode', 'vscode-insiders', 'vscodium', 'windsurf', 'zed', 'claude', 'raycast', 'goose', 'warp', 'kiro', 'trae', 'cline', 'lmstudio', 'jetbrains' );

	/**
	 * Validate a client-supplied redirect_uri, whether registered through DCR
	 * or listed in a Client ID Metadata Document.
	 *
	 * Accepts:
	 * - HTTPS URLs (remote/web clients such as claude.ai);
	 * - http:// loopback URLs (localhost, 127.0.0.1, [::1]), which native and
	 *   CLI clients listen on (RFC 8252 §7.3);
	 * - private-use URI schemes that desktop apps register with the OS, such
	 *   as cursor://anysphere.cursor-mcp/oauth/callback (RFC 8252 §7.1): the
	 *   known ones in NATIVE_REDIRECT_SCHEMES, and any reverse-domain scheme
	 *   (com.example.app:/callback). PKCE, which the authorize endpoint
	 *   requires, is what makes these safe: another app claiming the same
	 *   scheme gets a code it can't redeem.
	 *
	 * Plain http:// to a non-loopback host is rejected: the authorization code
	 * would cross the network in cleartext. So are schemes a browser would run
	 * itself (javascript:, data:, file:, ...), see BLOCKED_REDIRECT_SCHEMES.
	 *
	 * Printable ASCII only, and a web URI's host must be a plain hostname. The
	 * consent page shows that host as the one thing a client cannot dress up,
	 * so it has to read the way the browser will resolve it: a Unicode
	 * look-alike (a Cyrillic "а" in claude.ai) or a percent-encoded host would
	 * display as one domain and send the code to another. An internationalized
	 * domain is still accepted in its punycode (xn--) form, which is what gets
	 * displayed.
	 *
	 * Only values that sanitization leaves unchanged pass, so an accepted URI
	 * can be stored and compared verbatim.
	 */
	public static function is_valid_redirect_uri( string $uri ): bool {
		$scheme = strtolower( (string) wp_parse_url( $uri, PHP_URL_SCHEME ) );
		if ( '' === $uri || ! preg_match( '/^[a-z][a-z0-9+.\-]*$/', $scheme ) ) {
			return false;
		}

		// Empty, or altered by sanitization (embedded whitespace, quotes...):
		// reject. The URI's own scheme is allowed here so esc_url_raw() doesn't
		// blank out a native-app scheme; which schemes are acceptable is
		// decided below.
		if ( esc_url_raw( $uri, array( $scheme ) ) !== $uri ) {
			return false;
		}

		if ( 1 !== preg_match( '/^[\x21-\x7e]+$/', $uri ) ) {
			return false;
		}

		$parts = wp_parse_url( $uri );
		if ( ! is_array( $parts ) ) {
			return false;
		}
		$host = strtolower( (string) ( $parts['host'] ?? '' ) );

		if ( 'https' === $scheme || 'http' === $scheme ) {
			// No credentials part: "https://claude.ai@evil.example/" reads as
			// one site and goes to another.
			if ( isset( $parts['user'] ) || isset( $parts['pass'] ) ) {
				return false;
			}

			if ( 'http' === $scheme ) {
				// Loopback only. wp_parse_url returns [::1] for IPv6 as "[::1]".
				return in_array( $host, array( 'localhost', '127.0.0.1', '[::1]', '::1' ), true );
			}

			return self::is_plain_host( $host );
		}

		// A native-app scheme needs something after "scheme:" to route on.
		return self::is_native_redirect_scheme( $scheme )
			&& strlen( $uri ) > strlen( $scheme ) + 1;
	}

	/**
	 * Whether a host is a plain DNS name (letters, digits, hyphens, dots) or a
	 * bracketed IPv6 literal, i.e. something that is displayed exactly as the
	 * browser resolves it.
	 *
	 * @param string $host Lowercased host from wp_parse_url().
	 */
	private static function is_plain_host( string $host ): bool {
		if ( 1 === preg_match( '/^\[[0-9a-f:.]+\]$/', $host ) ) {
			return true;
		}

		return strlen( $host ) <= 253
			&& 1 === preg_match( '/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/', $host );
	}

	/**
	 * Whether a scheme is one a native MCP client may redirect to: a known
	 * client's scheme, or a reverse-domain one (RFC 8252 §7.1 recommends
	 * those, and no operating-system handler is named that way).
	 *
	 * @param string $scheme Lowercased URI scheme.
	 */
	private static function is_native_redirect_scheme( string $scheme ): bool {
		if ( in_array( $scheme, self::BLOCKED_REDIRECT_SCHEMES, true ) ) {
			return false;
		}

		if ( false !== strpos( $scheme, '.' ) ) {
			return true;
		}

		/**
		 * Filters the native-app URI schemes accepted in a redirect_uri.
		 *
		 * Add the scheme of an MCP client that redirects to its own scheme and
		 * isn't listed. Schemes a browser would run itself (javascript:,
		 * data:, ...) are refused whatever this returns.
		 *
		 * @param string[] $schemes Lowercase schemes, without "://".
		 */
		$schemes = (array) apply_filters( 'agent_connector_for_wp_oauth_redirect_schemes', self::NATIVE_REDIRECT_SCHEMES );

		return in_array( $scheme, array_map( 'strval', $schemes ), true );
	}

	/**
	 * Reduce a requested scope to the scopes this server knows.
	 *
	 * Anything else is dropped rather than stored or shown: the value comes
	 * from the client, so an unknown "scope" is free text it could use to
	 * describe itself on the consent page. Falls back to mcp:tools, the
	 * default, when nothing known is left.
	 *
	 * @param mixed $scope The raw scope parameter (space-separated).
	 */
	public static function normalize_scope( $scope ): string {
		$requested = is_string( $scope ) ? preg_split( '/\s+/', $scope, -1, PREG_SPLIT_NO_EMPTY ) : array();
		$known     = array_values( array_intersect( self::SCOPES, is_array( $requested ) ? $requested : array() ) );

		return array() === $known ? 'mcp:tools' : implode( ' ', $known );
	}

	/**
	 * Whether a requested redirect_uri is one of the client's.
	 *
	 * Matches exactly, except that a loopback redirect may use any port
	 * (RFC 8252 §7.3): native and CLI clients listen on whichever port is free,
	 * while a metadata document can only list a fixed URI.
	 *
	 * @param string   $redirect_uri The redirect_uri from the request, already sanitized.
	 * @param string[] $registered   The client's redirect_uris.
	 */
	public static function redirect_uri_allowed( string $redirect_uri, array $registered ): bool {
		if ( '' === $redirect_uri ) {
			return false;
		}

		if ( in_array( $redirect_uri, $registered, true ) ) {
			return true;
		}

		$portless = self::without_loopback_port( $redirect_uri );
		if ( null === $portless ) {
			return false;
		}

		foreach ( $registered as $uri ) {
			if ( is_string( $uri ) && self::without_loopback_port( $uri ) === $portless ) {
				return true;
			}
		}

		return false;
	}

	/**
	 * A loopback http:// URI with its port removed, or null for any other URI.
	 *
	 * @param string $uri The redirect URI.
	 */
	private static function without_loopback_port( string $uri ): ?string {
		$portless = preg_replace( '#^(http://(?:127\.0\.0\.1|\[::1\]|localhost))(?::\d+)?(?=[/?]|$)#i', '$1', $uri, 1, $count );

		return 1 === $count && is_string( $portless ) ? $portless : null;
	}

	/**
	 * A redirect_uri from a request, returned verbatim when it's one this
	 * server could accept, or '' otherwise. Callers then check it against the
	 * client's list with redirect_uri_allowed().
	 *
	 * @param mixed $uri The raw request parameter.
	 */
	public static function sanitize_redirect_uri( $uri ): string {
		$uri = is_string( $uri ) ? $uri : '';
		return self::is_valid_redirect_uri( $uri ) ? $uri : '';
	}

	/**
	 * Handle CORS preflight (OPTIONS) requests for OAuth/MCP endpoints.
	 */
	public static function handle_preflight(): void {
		if ( ! isset( $_SERVER['REQUEST_METHOD'] ) || 'OPTIONS' !== $_SERVER['REQUEST_METHOD'] ) {
			return;
		}

		$request_uri = isset( $_SERVER['REQUEST_URI'] )
			? sanitize_text_field( wp_unslash( $_SERVER['REQUEST_URI'] ) )
			: '';

		$needs_cors = false !== strpos( $request_uri, self::REST_NAMESPACE )
			|| false !== strpos( $request_uri, '.well-known/oauth' )
			|| false !== strpos( $request_uri, '/mcp/' );

		if ( ! $needs_cors ) {
			return;
		}

		self::send_cors_headers();
		status_header( 204 );
		exit;
	}

	/**
	 * Whether an Origin is a page served from the user's own machine
	 * (http://localhost, http://127.0.0.1 or http://[::1], on any port).
	 *
	 * Allowed by default so browser-based developer tools that run locally,
	 * such as the MCP Inspector, work without configuration: their port
	 * varies, so they can't be listed. A remote website can't claim such an
	 * origin, and every endpoint still requires its own credentials (a
	 * Bearer token, a code plus PKCE verifier), which CORS never replaces.
	 *
	 * @param string $origin The request's Origin header.
	 */
	private static function is_allowed_loopback_origin( string $origin ): bool {
		if ( 1 !== preg_match( '#^http://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$#', $origin ) ) {
			return false;
		}

		/**
		 * Filters whether loopback origins may make cross-origin OAuth/MCP
		 * requests. Return false to allow only the listed origins.
		 *
		 * @param bool   $allow  Whether to allow the origin. Default true.
		 * @param string $origin The loopback origin, e.g. http://localhost:6274.
		 */
		return (bool) apply_filters( 'agent_connector_for_wp_oauth_allow_loopback_origins', true, $origin );
	}

	/**
	 * Send CORS headers when the Origin is allowed.
	 *
	 * Defaults to the popular browser-based agent clients; extend via the
	 * `agent_connector_for_wp_oauth_allowed_origins` filter. Loopback origins
	 * are allowed too, see is_allowed_loopback_origin().
	 *
	 * Two things core does for every REST response are undone here, on the
	 * routes this is called for: it echoes back whatever Origin asked, which
	 * would make the list above decorative, and it allows credentials. These
	 * endpoints authenticate with a Bearer token or a body parameter, never a
	 * cookie, so no cross-origin page has a reason to send them credentials.
	 */
	public static function send_cors_headers(): void {
		$origin = isset( $_SERVER['HTTP_ORIGIN'] )
			? sanitize_url( wp_unslash( $_SERVER['HTTP_ORIGIN'] ) )
			: '';

		/**
		 * Filters the origins allowed to make cross-origin OAuth/MCP requests.
		 *
		 * Defaults cover the popular browser-based agent clients. Native/desktop
		 * clients (Claude Desktop, Grok Build, VS Code, etc.) don't send an Origin
		 * header, so they are unaffected by CORS and need no entry here.
		 *
		 * @param string[] $origins Allowed origins (scheme + host, no trailing slash).
		 */
		$allowed_origins = (array) apply_filters(
			'agent_connector_for_wp_oauth_allowed_origins',
			array(
				// Anthropic Claude.
				'https://claude.ai',
				'https://claude.com',
				// OpenAI ChatGPT.
				'https://chatgpt.com',
				'https://chat.openai.com',
				'https://platform.openai.com',
				// Google Gemini.
				'https://gemini.google.com',
				// Microsoft Copilot.
				'https://copilot.microsoft.com',
				'https://m365.cloud.microsoft',
				// Perplexity.
				'https://www.perplexity.ai',
				'https://perplexity.ai',
				// Mistral Le Chat.
				'https://chat.mistral.ai',
			)
		);

		if ( in_array( $origin, $allowed_origins, true ) || self::is_allowed_loopback_origin( $origin ) ) {
			header( 'Access-Control-Allow-Origin: ' . $origin );
		} else {
			header_remove( 'Access-Control-Allow-Origin' );
		}

		header( 'Access-Control-Allow-Methods: GET, POST, OPTIONS' );
		header( 'Access-Control-Allow-Headers: Authorization, Content-Type' );
		header_remove( 'Access-Control-Allow-Credentials' );
		header( 'Vary: Origin' );
	}

	/**
	 * Reshape errors on this server's routes into OAuth's error format.
	 *
	 * The handlers return WP_Error, which the REST API renders as
	 * {code, message, data}. OAuth clients expect {error, error_description}
	 * (RFC 6749 §5.2 for the token endpoint, RFC 7591 §3.2.2 for
	 * registration) and treat anything else as unreadable; Grok Build, for
	 * example, reports "Invalid OAuth error response" instead of the reason.
	 *
	 * @param mixed           $response The dispatched response.
	 * @param WP_REST_Server  $server   The REST server.
	 * @param WP_REST_Request $request  The request.
	 * @return mixed
	 */
	public static function format_oauth_error( $response, $server, $request ) {
		if (
			! $response instanceof WP_REST_Response
			|| ! $request instanceof WP_REST_Request
			|| $response->get_status() < 400
			|| 0 !== strpos( $request->get_route(), '/' . self::REST_NAMESPACE . '/' )
		) {
			return $response;
		}

		$data = $response->get_data();
		if ( ! is_array( $data ) || isset( $data['error'] ) || ! isset( $data['code'] ) ) {
			return $response;
		}

		$response->set_data(
			array(
				'error'             => (string) $data['code'],
				'error_description' => (string) ( $data['message'] ?? '' ),
			)
		);
		return $response;
	}

	/**
	 * Add CORS + cache-control headers to REST responses on our routes.
	 */
	public static function add_cors_filters(): void {
		add_filter(
			'rest_pre_serve_request',
			static function ( $served, $result, $request ) {
				$route = $request->get_route();

				// Drop stray output before the JSON goes out (see buffer_stray_output()).
				self::discard_stray_output();

				if ( 0 === strpos( $route, '/' . self::REST_NAMESPACE . '/' ) || 0 === strpos( $route, '/mcp/' ) ) {
					self::send_cors_headers();
				}

				// Nothing these endpoints return may be cached: token responses
				// (RFC 6749 §5.1), a registration's client_secret, errors.
				if ( 0 === strpos( $route, '/' . self::REST_NAMESPACE . '/' ) ) {
					header( 'Cache-Control: no-store' );
					header( 'Pragma: no-cache' );
				}

				return $served;
			},
			// After core's rest_send_cors_headers() (priority 10), whose
			// headers send_cors_headers() replaces.
			20,
			4
		);
	}

	/**
	 * Output-buffer level opened by buffer_stray_output(), or 0 when none.
	 */
	private static int $stray_buffer_level = 0;

	/**
	 * Start buffering output for requests to this server's routes.
	 *
	 * On sites that display PHP errors, a notice raised by another plugin
	 * during the REST bootstrap (e.g. hooking the deprecated rest_enabled
	 * filter) is printed before these endpoints respond. That output sends the
	 * headers early, so the consent page loses its Content-Type and its
	 * anti-framing headers, redirects fail, and JSON responses arrive
	 * corrupted. Buffering from here lets discard_stray_output() drop it
	 * before any of our own headers or body go out. The notices still reach
	 * the debug log when one is configured.
	 */
	public static function buffer_stray_output(): void {
		// rest_api_init also fires outside real REST requests (e.g. when core
		// builds the REST server for embeds), where there is no parsed route.
		$route = isset( $GLOBALS['wp'] ) && is_object( $GLOBALS['wp'] )
			? (string) ( $GLOBALS['wp']->query_vars['rest_route'] ?? '' )
			: '';
		if ( 0 !== strpos( $route, '/' . self::REST_NAMESPACE . '/' ) || self::$stray_buffer_level ) {
			return;
		}

		ob_start();
		self::$stray_buffer_level = ob_get_level();
	}

	/**
	 * Throw away whatever buffer_stray_output() captured and stop buffering.
	 */
	public static function discard_stray_output(): void {
		if ( ! self::$stray_buffer_level ) {
			return;
		}

		while ( ob_get_level() >= self::$stray_buffer_level ) {
			ob_end_clean();
		}
		self::$stray_buffer_level = 0;
	}
}
