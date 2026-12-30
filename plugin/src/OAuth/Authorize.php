<?php
/**
 * OAuth 2.1 authorization endpoint: consent page display and processing.
 *
 * @package AgentConnectorForWp
 */

declare( strict_types=1 );

namespace AgentConnectorForWp\OAuth;

use AgentConnectorForWp\Support\Config;
use WP_Error;
use WP_REST_Request;

defined( 'ABSPATH' ) || exit;

/**
 * GET renders the consent page; POST processes approve/deny.
 *
 * IMPORTANT — admin-only consent: this plugin grants root-equivalent
 * capability (shell, PHP eval, filesystem) to the agents acting on a token,
 * so unlike a generic OAuth server, ONLY administrators / super admins
 * ({@see Config::has_admin_access}) may authorize a client. A logged-in
 * non-admin never sees a consent page.
 *
 * Nothing here redirects the browser to the client on its own before an
 * administrator has submitted the consent form. Clients are self-declared
 * (registration is public, and anyone can publish a metadata document), so
 * an automatic error redirect would make this endpoint an open redirector: a
 * link on this site's domain that bounces any visitor to a URL of the
 * sender's choosing (RFC 9700 §4.11.2). A request that fails before consent
 * is explained on a page instead, with a link that hands the error back to
 * the client when the user chooses to follow it.
 */
final class Authorize {

	/**
	 * Nonce action for the consent form.
	 */
	private const NONCE_ACTION = 'acfw_oauth_authorize';

	/**
	 * Form field carrying the nonce. Named to avoid the REST API's reserved
	 * `_wpnonce` parameter.
	 */
	private const NONCE_FIELD = 'acfw_oauth_nonce';

	/**
	 * Form field carrying the ID of the pending request (see
	 * remember_request()).
	 */
	private const REQUEST_FIELD = 'acfw_oauth_request';

	/**
	 * Transient prefix for pending requests, and how long one may sit on the
	 * consent page before it has to be started again.
	 */
	private const REQUEST_PREFIX = 'acfw_oauth_req_';
	private const REQUEST_TTL    = 30 * MINUTE_IN_SECONDS;

	/**
	 * GET /authorize — validate params, check admin login, render consent page.
	 *
	 * @param WP_REST_Request $request The incoming REST request.
	 * @return WP_Error|void
	 */
	public static function handle_get( WP_REST_Request $request ) {
		// This handler writes its own headers and HTML (or redirects), so
		// clear any stray output first; see Server::buffer_stray_output().
		Server::discard_stray_output();

		$params = self::extract_params( $request );

		// Establish the client and its redirect target first. Without a known
		// client and one of its redirect_uris there is nothing to offer the
		// user a way back to, so these two failures are reported to the
		// browser alone.
		//
		// For a client_id that is a metadata document URL, resolving the
		// client fetches the document from the client's server (see Clients).
		// Only do that for an administrator: otherwise any anonymous visitor
		// could make this site send outbound requests (each holding a worker
		// for up to the fetch timeout) and fill the cache with documents
		// nobody will approve. The login redirect needs nothing from the
		// client, so it can safely come first; the cost is that a broken
		// document is reported after login rather than before.
		if ( Clients::is_metadata_url( $params['client_id'] ) ) {
			self::restore_user_from_cookie();

			if ( ! is_user_logged_in() ) {
				self::redirect_to_login( $params );
			}

			// There is no trusted redirect_uri yet, so a non-admin can only be
			// told in the browser.
			if ( ! Config::has_admin_access() ) {
				return new WP_Error(
					'access_denied',
					'Only administrators may authorize agent access to this site.',
					array( 'status' => 403 )
				);
			}
		}

		// Otherwise this looks up a registered client.
		$client = Clients::get( $params['client_id'] );
		if ( is_wp_error( $client ) ) {
			return $client;
		}

		// Match redirect_uri against the client's list (exactly, but for the
		// port of a loopback redirect).
		if ( ! Server::redirect_uri_allowed( $params['redirect_uri'], $client['redirect_uris'] ) ) {
			return new WP_Error(
				'invalid_redirect_uri',
				'redirect_uri does not match registered URIs.',
				array( 'status' => 400 )
			);
		}

		// The REST API strips cookie auth without a wp_rest nonce; this is a
		// browser redirect flow, so restore the user from the logged_in cookie.
		self::restore_user_from_cookie();

		if ( ! is_user_logged_in() ) {
			self::redirect_to_login( $params );
		}

		// From here on a failure is shown, with a link back to the client,
		// rather than redirected: see the class docblock.

		// Admin-only consent (see class docblock).
		if ( ! Config::has_admin_access() ) {
			self::render_error_page(
				403,
				__( 'Only administrators can connect an agent to this site.', 'agent-connector' ),
				$params,
				'access_denied',
				'Only administrators may authorize agent access to this site.'
			);
		}

		if ( 'code' !== $params['response_type'] ) {
			self::render_error_page(
				400,
				__( 'This application sent a request this site does not support.', 'agent-connector' ),
				$params,
				'unsupported_response_type',
				'Only response_type=code is supported.'
			);
		}

		// PKCE S256 is mandatory (OAuth 2.1).
		if ( 'S256' !== $params['code_challenge_method'] || '' === $params['code_challenge'] ) {
			self::render_error_page(
				400,
				__( 'This application sent a request without the protection this site requires (PKCE).', 'agent-connector' ),
				$params,
				'invalid_request',
				'PKCE with S256 is required.'
			);
		}

		self::render_authorize_page( $client, $params );
		exit;
	}

	/**
	 * Send the browser to the login screen, returning to this request after.
	 *
	 * @param array<string,string> $params The authorize request parameters.
	 * @return never
	 */
	private static function redirect_to_login( array $params ): void {
		$current_url = rest_url( Server::REST_NAMESPACE . '/authorize' ) . '?' . http_build_query( $params );
		wp_safe_redirect( wp_login_url( $current_url ) );
		exit;
	}

	/**
	 * Hand an error back to the client by redirect (RFC 6749 §4.1.2.1).
	 *
	 * Only for the consent form's own submission (handle_post()), where an
	 * administrator has just acted on a request whose client and redirect_uri
	 * were validated. Anything earlier uses render_error_page(): see the
	 * class docblock.
	 *
	 * @param string $redirect_uri Validated redirect URI.
	 * @param string $error        OAuth error code.
	 * @param string $description  Human-readable description for the client.
	 * @param string $state        Client state to echo back; '' when absent.
	 * @return never
	 */
	private static function redirect_with_error( string $redirect_uri, string $error, string $description, string $state = '' ): void {
		// phpcs:ignore WordPress.Security.SafeRedirect.wp_redirect_wp_redirect -- External client redirect_uri, validated against the client's list by the caller.
		wp_redirect( self::error_redirect_url( $redirect_uri, $error, $description, $state ) );
		exit;
	}

	/**
	 * POST /authorize — process the consent form (approve or deny).
	 *
	 * The form carries only a request ID and a nonce bound to it. What is
	 * being approved (client, redirect_uri, PKCE challenge, state) comes from
	 * the record remember_request() stored when the consent page was shown,
	 * never from the submission, so the code issued is for exactly what the
	 * administrator saw, and a record is good for one decision.
	 *
	 * @param WP_REST_Request $request The incoming REST request.
	 * @return WP_Error|void
	 */
	public static function handle_post( WP_REST_Request $request ) {
		Server::discard_stray_output();
		self::restore_user_from_cookie();

		$request_id = (string) ( $request->get_param( self::REQUEST_FIELD ) ?? '' );
		$request_id = 1 === preg_match( '/^[a-f0-9]{32}$/', $request_id ) ? $request_id : '';

		// Bound to the user's session and to this one request. A logged-out
		// submission fails here too.
		$nonce = sanitize_text_field( (string) ( $request->get_param( self::NONCE_FIELD ) ?? '' ) );
		if ( '' === $request_id || ! wp_verify_nonce( $nonce, self::NONCE_ACTION . '|' . $request_id ) ) {
			return new WP_Error( 'invalid_nonce', 'Security check failed.', array( 'status' => 403 ) );
		}

		$pending = self::take_request( $request_id );
		if ( null === $pending ) {
			return new WP_Error(
				'invalid_request',
				'This authorization request has expired or was already answered. Go back to the application and connect again.',
				array( 'status' => 400 )
			);
		}

		$action       = sanitize_text_field( (string) ( $request->get_param( 'action' ) ?? '' ) );
		$client_id    = $pending['client_id'];
		$redirect_uri = $pending['redirect_uri'];
		$state        = $pending['state'];

		// The redirect_uri was checked against the client when the consent
		// page was shown to this administrator, and this is their own
		// submission of that page, so failures from here on go back to the
		// waiting client.
		if ( ! Config::has_admin_access() ) {
			self::redirect_with_error(
				$redirect_uri,
				'access_denied',
				'Only administrators may authorize agent access to this site.',
				$state
			);
		}

		// User denied authorization.
		if ( 'authorize' !== $action ) {
			self::redirect_with_error(
				$redirect_uri,
				'access_denied',
				'User denied the authorization request.',
				$state
			);
		}

		// The client may have been revoked, or have changed its redirect_uris,
		// while the consent page was open.
		$client = Clients::get( $client_id );
		if ( is_wp_error( $client ) || ! Server::redirect_uri_allowed( $redirect_uri, $client['redirect_uris'] ) ) {
			return new WP_Error( 'invalid_client', 'Invalid client or redirect URI.', array( 'status' => 400 ) );
		}

		// A metadata-document client is stored on its first approval, so the
		// token endpoint and the Connections screen can find it.
		if ( ! Clients::remember( $client ) ) {
			self::redirect_with_error(
				$redirect_uri,
				'server_error',
				'Could not record the authorized client.',
				$state
			);
		}

		$code = Db::insert_code(
			array(
				'client_id'             => $client_id,
				'user_id'               => get_current_user_id(),
				'redirect_uri'          => $redirect_uri,
				'scope'                 => $pending['scope'],
				'code_challenge'        => $pending['code_challenge'],
				'code_challenge_method' => 'S256',
			)
		);

		if ( false === $code ) {
			self::redirect_with_error(
				$redirect_uri,
				'server_error',
				'Could not generate authorization code.',
				$state
			);
		}

		// add_query_arg() does not encode the values it adds; state must reach
		// the client exactly as it was sent.
		$success_args = array( 'code' => rawurlencode( $code ) );
		if ( '' !== $state ) {
			$success_args['state'] = rawurlencode( $state );
		}
		$success_url = add_query_arg( $success_args, $redirect_uri );
		// phpcs:ignore WordPress.Security.SafeRedirect.wp_redirect_wp_redirect -- The client's redirect_uri, checked against its list before the consent page was shown and again above.
		wp_redirect( $success_url );
		exit;
	}

	/**
	 * Store the request an administrator is about to be asked about, and
	 * return its ID for the consent form.
	 *
	 * @param array<string,string> $params The validated authorize parameters.
	 */
	private static function remember_request( array $params ): string {
		$request_id = bin2hex( random_bytes( 16 ) );

		set_transient(
			self::REQUEST_PREFIX . $request_id,
			array(
				'user_id'        => get_current_user_id(),
				'client_id'      => $params['client_id'],
				'redirect_uri'   => $params['redirect_uri'],
				'scope'          => $params['scope'],
				'state'          => $params['state'],
				'code_challenge' => $params['code_challenge'],
			),
			self::REQUEST_TTL
		);

		return $request_id;
	}

	/**
	 * Fetch a pending request and delete it, so it can be answered once.
	 *
	 * @param string $request_id ID from remember_request().
	 * @return array{client_id:string,redirect_uri:string,scope:string,state:string,code_challenge:string}|null
	 *         Null when it is unknown, expired, already answered, or was shown
	 *         to a different user.
	 */
	private static function take_request( string $request_id ): ?array {
		$pending = get_transient( self::REQUEST_PREFIX . $request_id );
		delete_transient( self::REQUEST_PREFIX . $request_id );

		if ( ! is_array( $pending ) || get_current_user_id() !== (int) ( $pending['user_id'] ?? 0 ) ) {
			return null;
		}

		$out = array();
		foreach ( array( 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge' ) as $key ) {
			if ( ! is_string( $pending[ $key ] ?? null ) ) {
				return null;
			}
			$out[ $key ] = $pending[ $key ];
		}

		return $out;
	}

	/**
	 * The URL that hands an error to the client (RFC 6749 §4.1.2.1).
	 *
	 * @param string $redirect_uri The client's redirect URI.
	 * @param string $error        OAuth error code.
	 * @param string $description  Human-readable description for the client.
	 * @param string $state        Client state to echo back; '' when absent.
	 */
	private static function error_redirect_url( string $redirect_uri, string $error, string $description, string $state ): string {
		// add_query_arg() does not encode the values it adds, so encode them
		// here; state must reach the client exactly as it was sent.
		$args = array(
			'error'             => rawurlencode( $error ),
			'error_description' => rawurlencode( $description ),
		);
		if ( '' !== $state ) {
			$args['state'] = rawurlencode( $state );
		}

		return add_query_arg( $args, $redirect_uri );
	}

	/**
	 * Headers for the pages this endpoint renders itself.
	 *
	 * @param int $status HTTP status code.
	 */
	private static function send_page_headers( int $status ): void {
		status_header( $status );
		header( 'Content-Type: text/html; charset=utf-8' );

		// Anti-clickjacking. These pages are rendered by the REST API, so they
		// get none of the framing protection core puts on wp-admin/wp-login. A
		// framed consent screen would let an attacker with their own client
		// (DCR is public, and anyone can publish a metadata document) overlay
		// the Authorize button and trick a logged-in admin into granting a
		// token that fronts shell/PHP-eval abilities. The nonce is no defense:
		// it is rendered inside the framed page and submits with it.
		header( 'X-Frame-Options: DENY' );
		header( "Content-Security-Policy: frame-ancestors 'none'" );

		// The URL carries state and code_challenge; keep them out of the
		// Referer sent to any off-site asset (e.g. a CDN-hosted site icon).
		header( 'Referrer-Policy: no-referrer' );

		// The consent page carries a nonce and a request ID for one user; no
		// browser or proxy cache should keep a copy.
		header( 'Cache-Control: no-store' );
		header( 'Pragma: no-cache' );
	}

	/**
	 * Print the consent stylesheet.
	 */
	private static function print_styles(): void {
		wp_register_style(
			'acfw-oauth-authorize',
			plugins_url( 'assets/css/oauth-authorize.css', AGENT_CONNECTOR_FOR_WP_FILE ),
			array(),
			AGENT_CONNECTOR_FOR_WP_VERSION
		);
		wp_print_styles( 'acfw-oauth-authorize' );
	}

	/**
	 * Explain why a request can't go ahead, and offer the way back to the
	 * client, in place of redirecting there (see the class docblock).
	 *
	 * Only for a request whose client and redirect_uri have been validated:
	 * the link goes to that redirect_uri.
	 *
	 * @param int                  $status      HTTP status code.
	 * @param string               $message     What to tell the user (translated).
	 * @param array<string,string> $params      The authorize request parameters.
	 * @param string               $error       OAuth error code for the client.
	 * @param string               $description Error description for the client.
	 * @return never
	 */
	private static function render_error_page( int $status, string $message, array $params, string $error, string $description ): void {
		$site_name  = get_bloginfo( 'name' );
		$return_url = self::error_redirect_url( $params['redirect_uri'], $error, $description, $params['state'] );

		// esc_url() drops a URL whose scheme it doesn't know; the redirect
		// URI's own scheme was validated when the client declared it.
		$scheme    = strtolower( (string) wp_parse_url( $params['redirect_uri'], PHP_URL_SCHEME ) );
		$protocols = array_merge( wp_allowed_protocols(), array( $scheme ) );

		self::send_page_headers( $status );

		?><!DOCTYPE html>
<html <?php language_attributes(); ?>>
<head>
	<meta charset="<?php bloginfo( 'charset' ); ?>" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title><?php echo esc_html( __( 'Connection not authorized', 'agent-connector' ) . ' — ' . $site_name ); ?></title>
		<?php self::print_styles(); ?>
</head>
<body>
	<div class="acfw-oauth-card">
		<div class="acfw-oauth-header">
			<h1><?php echo esc_html( $site_name ); ?></h1>
			<p><?php esc_html_e( 'This connection was not authorized.', 'agent-connector' ); ?></p>
		</div>

		<div class="acfw-oauth-warning">
			<?php echo esc_html( $message ); ?>
		</div>

		<p class="acfw-oauth-redirect">
			<?php
			printf(
				/* translators: %s: origin (scheme + host) of the client's redirect URI */
				esc_html__( 'You can close this page, or return to %s to let the application know.', 'agent-connector' ),
				'<strong>' . esc_html( self::redirect_destination_label( $params['redirect_uri'] ) ) . '</strong>'
			);
			?>
		</p>

		<div class="acfw-oauth-actions">
			<a class="acfw-oauth-btn-deny" rel="noreferrer" href="<?php echo esc_url( $return_url, $protocols ); ?>">
				<?php esc_html_e( 'Return to the application', 'agent-connector' ); ?>
			</a>
		</div>
	</div>
</body>
</html>
		<?php
		exit;
	}

	/**
	 * Restore the current user from the logged_in cookie.
	 *
	 * The REST API intentionally clears cookie auth when there is no valid
	 * wp_rest nonce (CSRF protection). The authorize flow is a browser
	 * redirect, so there is no nonce on the initial GET. We validate the
	 * logged_in cookie directly via wp_validate_auth_cookie() and restore the
	 * user. This does NOT create or log in users — it only restores an
	 * already-authenticated session for the consent page.
	 */
	private static function restore_user_from_cookie(): void {
		if ( is_user_logged_in() ) {
			return;
		}

		$user_id = wp_validate_auth_cookie( '', 'logged_in' );
		if ( false !== $user_id ) {
			wp_set_current_user( $user_id );
		}
	}

	/**
	 * The origin (scheme + host + explicit port) of the client's redirect URI,
	 * for display on the consent page.
	 *
	 * The client name is chosen by the client (and, for a registered client,
	 * by anyone: registration is public), so the redirect origin is a signal
	 * on the page the client cannot dress up: it is where the browser will
	 * actually be sent with the authorization code. Reduced to the origin
	 * because the full URI is noise for that judgement (and can be very long).
	 *
	 * @param string $redirect_uri The validated redirect URI.
	 */
	private static function redirect_destination_label( string $redirect_uri ): string {
		$scheme = strtolower( (string) wp_parse_url( $redirect_uri, PHP_URL_SCHEME ) );
		$host   = strtolower( (string) wp_parse_url( $redirect_uri, PHP_URL_HOST ) );
		$port   = wp_parse_url( $redirect_uri, PHP_URL_PORT );

		if ( '' === $host ) {
			return $redirect_uri;
		}

		return $scheme . '://' . $host . ( null !== $port ? ':' . (string) $port : '' );
	}

	/**
	 * Extract and sanitize authorization parameters from the request.
	 *
	 * @param WP_REST_Request $request The incoming REST request.
	 * @return array<string,string>
	 */
	private static function extract_params( WP_REST_Request $request ): array {
		return array(
			'response_type'         => sanitize_text_field( (string) ( $request->get_param( 'response_type' ) ?? '' ) ),
			'client_id'             => Clients::sanitize_id( $request->get_param( 'client_id' ) ),
			'redirect_uri'          => Server::sanitize_redirect_uri( $request->get_param( 'redirect_uri' ) ),
			'scope'                 => Server::normalize_scope( $request->get_param( 'scope' ) ),
			'state'                 => self::state_param( $request ),
			'code_challenge'        => sanitize_text_field( (string) ( $request->get_param( 'code_challenge' ) ?? '' ) ),
			'code_challenge_method' => sanitize_text_field( (string) ( $request->get_param( 'code_challenge_method' ) ?? '' ) ),
		);
	}

	/**
	 * The client's state value, unchanged.
	 *
	 * State is opaque to the server and the client compares it byte for byte
	 * (VS Code's is a percent-encoded callback URL), so it is not run through
	 * sanitize_text_field(), which strips percent-encoded octets. It is only
	 * ever output escaped: esc_attr() on the consent form, rawurlencode() in
	 * the redirect.
	 *
	 * @param WP_REST_Request $request The incoming REST request.
	 */
	private static function state_param( WP_REST_Request $request ): string {
		$state = $request->get_param( 'state' );
		return is_string( $state ) ? $state : '';
	}

	/**
	 * Render the consent page HTML and styles.
	 *
	 * @param array<string,mixed>  $client The OAuth client row.
	 * @param array<string,string> $params The authorization request parameters.
	 */
	private static function render_authorize_page( array $client, array $params ): void {
		$current_user = wp_get_current_user();
		$site_name    = get_bloginfo( 'name' );
		$site_icon    = get_site_icon_url( 64 );
		$request_id   = self::remember_request( $params );
		$nonce        = wp_create_nonce( self::NONCE_ACTION . '|' . $request_id );
		$form_action  = rest_url( Server::REST_NAMESPACE . '/authorize' );

		// The domain serving a metadata document vouches for the client; a
		// registered client has nothing comparable to show.
		$client_host = Clients::metadata_host( (string) $client['client_id'] );

		self::send_page_headers( 200 );

		?><!DOCTYPE html>
<html <?php language_attributes(); ?>>
<head>
	<meta charset="<?php bloginfo( 'charset' ); ?>" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>
		<?php
		/* translators: %s: client application name */
		echo esc_html( sprintf( __( 'Authorize %s', 'agent-connector' ), (string) $client['client_name'] ) . ' — ' . $site_name );
		?>
	</title>
		<?php self::print_styles(); ?>
</head>
<body>
	<div class="acfw-oauth-card">
		<div class="acfw-oauth-header">
			<?php if ( $site_icon ) : ?>
				<img src="<?php echo esc_url( $site_icon ); ?>" alt="<?php echo esc_attr( $site_name ); ?>" />
			<?php endif; ?>
			<h1><?php echo esc_html( $site_name ); ?></h1>
			<p>
				<?php
				printf(
					/* translators: %s: client application name */
					esc_html__( 'The application %s is requesting agent access to your site.', 'agent-connector' ),
					'<strong>' . esc_html( (string) $client['client_name'] ) . '</strong>'
				);
				?>
			</p>
		</div>

		<div class="acfw-oauth-warning">
			<?php esc_html_e( 'Warning: Agent Connector gives your agent admin-equivalent capabilities to this WordPress installation. Only authorize applications you trust.', 'agent-connector' ); ?>
		</div>

		<div class="acfw-oauth-scopes">
			<h3><?php esc_html_e( 'What authorizing allows', 'agent-connector' ); ?></h3>
			<?php
			// Fixed text, whatever scope the client asked for. Every token
			// carries the authorizing administrator's full access (abilities
			// are gated by Support\Governance, not by scope), so listing the
			// requested scopes here would promise limits that don't exist.
			?>
			<ul>
				<li><?php esc_html_e( 'Use every tool and ability enabled on this site, with your administrator rights', 'agent-connector' ); ?></li>
			</ul>
		</div>

		<?php if ( '' !== $client_host ) : ?>
			<p class="acfw-oauth-redirect">
				<?php
				printf(
					/* translators: %s: domain hosting the client's metadata document */
					esc_html__( 'This application is identified by %s.', 'agent-connector' ),
					'<strong>' . esc_html( $client_host ) . '</strong>'
				);
				?>
			</p>
		<?php endif; ?>

		<p class="acfw-oauth-redirect">
			<?php
			printf(
				/* translators: %s: origin (scheme + host) of the client's redirect URI */
				esc_html__( 'After you authorize, your browser will be sent back to %s to hand the application its access.', 'agent-connector' ),
				'<strong>' . esc_html( self::redirect_destination_label( $params['redirect_uri'] ) ) . '</strong>'
			);
			?>
		</p>

		<p class="acfw-oauth-user">
			<?php
			printf(
				/* translators: %s: current user display name */
				esc_html__( 'Logged in as %s', 'agent-connector' ),
				'<strong>' . esc_html( $current_user->display_name ) . '</strong>'
			);
			?>
		</p>

		<form method="post" action="<?php echo esc_url( $form_action ); ?>">
			<input type="hidden" name="<?php echo esc_attr( self::NONCE_FIELD ); ?>" value="<?php echo esc_attr( $nonce ); ?>" />
			<input type="hidden" name="<?php echo esc_attr( self::REQUEST_FIELD ); ?>" value="<?php echo esc_attr( $request_id ); ?>" />

			<div class="acfw-oauth-actions">
				<button type="submit" name="action" value="deny" class="acfw-oauth-btn-deny">
					<?php esc_html_e( 'Deny', 'agent-connector' ); ?>
				</button>
				<button type="submit" name="action" value="authorize" class="acfw-oauth-btn-authorize">
					<?php esc_html_e( 'Authorize', 'agent-connector' ); ?>
				</button>
			</div>
		</form>
	</div>
</body>
</html>
		<?php
	}
}
