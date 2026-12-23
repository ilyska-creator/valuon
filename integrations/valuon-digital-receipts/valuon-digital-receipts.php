<?php
/**
 * Plugin Name:       Valuon Digital Receipts for WooCommerce
 * Plugin URI:        https://valuon.online/docs
 * Description:       Automatically issue cryptographically signed (Ed25519) digital receipts and warranties for WooCommerce orders via Valuon, with automatic refund/void sync and buyer receipt links.
 * Version:           1.1.2
 * Requires at least: 6.2
 * Requires PHP:      7.4
 * Requires Plugins:  woocommerce
 * Author:            Valuon
 * Author URI:        https://valuon.online
 * License:           GPLv2 or later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       valuon-digital-receipts-for-woocommerce
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'VALUON_DR_VERSION', '1.1.2' );
define( 'VALUON_DR_API_BASE', 'https://valuon.online/api/v1/receipts' );
define( 'VALUON_DR_OPTION_KEY', 'valuon_dr_settings' );
define( 'VALUON_DR_SHOP_CACHE_KEY', 'valuon_dr_shop_info' );

/**
 * Declare WooCommerce High-Performance Order Storage (HPOS) compatibility.
 */
add_action(
	'before_woocommerce_init',
	function () {
		if ( class_exists( \Automattic\WooCommerce\Utilities\FeaturesUtil::class ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
		}
	}
);

/**
 * Retrieve plugin settings with safe defaults.
 *
 * @return array
 */
function valuon_dr_get_settings() {
	$defaults = array(
		'api_key'                 => '',
		'trigger_status'          => 'processing_and_completed',
		'default_warranty_months' => 24,
		'show_on_thankyou'        => 1,
		'show_in_email'           => 1,
	);
	$saved = get_option( VALUON_DR_OPTION_KEY, array() );
	if ( ! is_array( $saved ) ) {
		$saved = array();
	}
	return wp_parse_args( $saved, $defaults );
}

/**
 * Sanitize plugin settings before saving.
 *
 * @param array $input Raw submitted settings.
 * @return array
 */
function valuon_dr_sanitize_settings( $input ) {
	$existing = valuon_dr_get_settings();
	$clean    = array();

	$submitted_key = isset( $input['api_key'] ) ? trim( sanitize_text_field( wp_unslash( $input['api_key'] ) ) ) : '';
	if ( ! empty( $input['clear_api_key'] ) ) {
		$clean['api_key'] = '';
	} elseif ( '' !== $submitted_key ) {
		$clean['api_key'] = $submitted_key;
	} else {
		$clean['api_key'] = (string) $existing['api_key'];
	}

	$allowed_triggers = array( 'processing_and_completed', 'completed_only' );
	$trigger          = isset( $input['trigger_status'] ) ? sanitize_text_field( wp_unslash( $input['trigger_status'] ) ) : 'processing_and_completed';
	$clean['trigger_status'] = in_array( $trigger, $allowed_triggers, true ) ? $trigger : 'processing_and_completed';

	$warranty = isset( $input['default_warranty_months'] ) ? absint( $input['default_warranty_months'] ) : 24;
	$clean['default_warranty_months'] = min( 120, $warranty );

	$clean['show_on_thankyou'] = ! empty( $input['show_on_thankyou'] ) ? 1 : 0;
	$clean['show_in_email']    = ! empty( $input['show_in_email'] ) ? 1 : 0;

	delete_transient( VALUON_DR_SHOP_CACHE_KEY );
	if ( ! empty( $clean['api_key'] ) && 0 === strpos( $clean['api_key'], 'vl_live_' ) ) {
		valuon_dr_fetch_shop_info( $clean['api_key'], true );
	}

	return $clean;
}

/**
 * Fetch connected Valuon shop metadata (name, currency, country) using the Shop API key.
 *
 * @param string $api_key       Shop API key.
 * @param bool   $force_refresh Bypass transient cache when true.
 * @return array|WP_Error
 */
function valuon_dr_fetch_shop_info( $api_key = '', $force_refresh = false ) {
	$key = trim( (string) $api_key );
	if ( '' === $key ) {
		$settings = valuon_dr_get_settings();
		$key      = trim( (string) $settings['api_key'] );
	}
	if ( '' === $key || 0 !== strpos( $key, 'vl_live_' ) ) {
		return new WP_Error(
			'missing_key',
			__( 'Please enter a valid Valuon Shop API key starting with vl_live_.', 'valuon-digital-receipts-for-woocommerce' )
		);
	}

	if ( ! $force_refresh ) {
		$cached = get_transient( VALUON_DR_SHOP_CACHE_KEY );
		if ( is_array( $cached ) && ! empty( $cached['shop_name'] ) ) {
			return $cached;
		}
	}

	$response = wp_remote_get(
		VALUON_DR_API_BASE . '/shop',
		array(
			'timeout' => 10,
			'headers' => array(
				'Authorization' => 'Bearer ' . $key,
			),
		)
	);

	if ( is_wp_error( $response ) ) {
		return $response;
	}

	$code = (int) wp_remote_retrieve_response_code( $response );
	$data = json_decode( (string) wp_remote_retrieve_body( $response ), true );
	if ( $code < 200 || $code >= 300 || ! is_array( $data ) || empty( $data['shop_name'] ) ) {
		$msg = ( is_array( $data ) && ! empty( $data['message'] ) )
			? sanitize_text_field( (string) $data['message'] )
			: ( ( is_array( $data ) && ! empty( $data['error'] ) ) ? sanitize_text_field( (string) $data['error'] ) : ( 'HTTP ' . $code ) );
		return new WP_Error( 'api_error', $msg );
	}

	$info = array(
		'shop_id'   => sanitize_text_field( (string) ( $data['shop_id'] ?? '' ) ),
		'shop_name' => sanitize_text_field( (string) $data['shop_name'] ),
		'currency'  => strtoupper( sanitize_text_field( (string) ( $data['currency'] ?? 'EUR' ) ) ),
		'country'   => strtoupper( sanitize_text_field( (string) ( $data['country'] ?? '' ) ) ),
	);
	set_transient( VALUON_DR_SHOP_CACHE_KEY, $info, DAY_IN_SECONDS );
	return $info;
}

/**
 * AJAX handler: test API key connection from the plugin settings page.
 */
add_action(
	'wp_ajax_valuon_dr_test_connection',
	function () {
		if ( ! current_user_can( 'manage_woocommerce' ) ) {
			wp_send_json_error( array( 'message' => __( 'Permission denied.', 'valuon-digital-receipts-for-woocommerce' ) ), 403 );
		}
		check_ajax_referer( 'valuon_dr_test_connection', 'nonce' );

		$submitted_key = isset( $_POST['api_key'] ) ? trim( sanitize_text_field( wp_unslash( $_POST['api_key'] ) ) ) : '';
		$info          = valuon_dr_fetch_shop_info( $submitted_key, true );
		if ( is_wp_error( $info ) ) {
			wp_send_json_error( array( 'message' => $info->get_error_message() ), 400 );
		}

		$wc_currency       = function_exists( 'get_woocommerce_currency' ) ? strtoupper( (string) get_woocommerce_currency() ) : '';
		$shop_currency     = strtoupper( (string) ( $info['currency'] ?? '' ) );
		$currency_mismatch = ( '' !== $wc_currency && '' !== $shop_currency && $wc_currency !== $shop_currency );

		wp_send_json_success(
			array(
				'shop_name'         => $info['shop_name'],
				'currency'          => $shop_currency,
				'wc_currency'       => $wc_currency,
				'currency_mismatch' => $currency_mismatch,
				'message'           => sprintf(
					/* translators: 1: shop name, 2: shop currency */
					__( 'Connected to %1$s (%2$s).', 'valuon-digital-receipts-for-woocommerce' ),
					$info['shop_name'],
					$shop_currency
				),
			)
		);
	}
);

/**
 * Register Settings API fields.
 */
add_action(
	'admin_init',
	function () {
		register_setting(
			'valuon_dr_settings_group',
			VALUON_DR_OPTION_KEY,
			array(
				'type'              => 'array',
				'sanitize_callback' => 'valuon_dr_sanitize_settings',
			)
		);
	}
);

/**
 * Add submenu page under WooCommerce.
 */
add_action(
	'admin_menu',
	function () {
		add_submenu_page(
			'woocommerce',
			__( 'Valuon Digital Receipts', 'valuon-digital-receipts-for-woocommerce' ),
			__( 'Valuon Receipts', 'valuon-digital-receipts-for-woocommerce' ),
			'manage_woocommerce',
			'valuon-digital-receipts-for-woocommerce',
			'valuon_dr_render_settings_page'
		);
	}
);

/**
 * Add quick Settings link on the Plugins list page.
 */
add_filter(
	'plugin_action_links_' . plugin_basename( __FILE__ ),
	function ( $links ) {
		$settings_url = admin_url( 'admin.php?page=valuon-digital-receipts-for-woocommerce' );
		array_unshift(
			$links,
			'<a href="' . esc_url( $settings_url ) . '">' . esc_html__( 'Settings', 'valuon-digital-receipts-for-woocommerce' ) . '</a>'
		);
		return $links;
	}
);

/**
 * Render admin settings page.
 */
function valuon_dr_render_settings_page() {
	if ( ! current_user_can( 'manage_woocommerce' ) ) {
		return;
	}
	$settings      = valuon_dr_get_settings();
	$has_saved_key = ! empty( $settings['api_key'] );
	$shop_info     = $has_saved_key ? valuon_dr_fetch_shop_info( $settings['api_key'], false ) : null;
	$wc_currency   = function_exists( 'get_woocommerce_currency' ) ? strtoupper( (string) get_woocommerce_currency() ) : '';
	$shop_currency = ( is_array( $shop_info ) && ! empty( $shop_info['currency'] ) ) ? strtoupper( (string) $shop_info['currency'] ) : '';
	$has_mismatch  = ( '' !== $wc_currency && '' !== $shop_currency && $wc_currency !== $shop_currency );
	?>
	<div class="wrap">
		<h1><?php echo esc_html__( 'Valuon Digital Receipts for WooCommerce', 'valuon-digital-receipts-for-woocommerce' ); ?></h1>
		<p>
			<?php
			echo wp_kses_post(
				sprintf(
					/* translators: 1: Valuon business URL, 2: Valuon docs URL */
					__( 'Connect your store to <a href="%1$s" target="_blank" rel="noopener noreferrer">Valuon Business Panel</a> to automatically issue cryptographically signed digital receipts and warranties. <a href="%2$s" target="_blank" rel="noopener noreferrer">Read API Docs</a>.', 'valuon-digital-receipts-for-woocommerce' ),
					esc_url( 'https://valuon.online/business' ),
					esc_url( 'https://valuon.online/docs' )
				)
			);
			?>
		</p>

		<?php if ( $has_mismatch ) : ?>
			<div class="notice notice-warning" id="valuon-dr-currency-warning">
				<p>
					<strong><?php echo esc_html__( 'Currency mismatch detected:', 'valuon-digital-receipts-for-woocommerce' ); ?></strong>
					<?php
					echo esc_html(
						sprintf(
							/* translators: 1: WooCommerce currency, 2: Valuon shop currency, 3: Valuon shop name */
							__( 'Your WooCommerce store currency is %1$s, but your Valuon shop "%3$s" is configured for %2$s. Receipts will be recorded in %2$s — please align currencies to avoid incorrect totals.', 'valuon-digital-receipts-for-woocommerce' ),
							$wc_currency,
							$shop_currency,
							$shop_info['shop_name']
						)
					);
					?>
				</p>
			</div>
		<?php endif; ?>

		<form method="post" action="options.php">
			<?php settings_fields( 'valuon_dr_settings_group' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row">
						<label for="valuon_dr_api_key"><?php echo esc_html__( 'Shop API Key', 'valuon-digital-receipts-for-woocommerce' ); ?></label>
					</th>
					<td>
						<?php
						$masked_hint = $has_saved_key
							? substr( (string) $settings['api_key'], 0, 12 ) . str_repeat( '•', 12 ) . ' (' . __( 'saved — leave blank to keep', 'valuon-digital-receipts-for-woocommerce' ) . ')'
							: 'vl_live_...';
						?>
						<input
							type="password"
							id="valuon_dr_api_key"
							name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[api_key]"
							value=""
							class="regular-text"
							autocomplete="new-password"
							placeholder="<?php echo esc_attr( $masked_hint ); ?>"
						/>
						<button type="button" class="button button-secondary" id="valuon_dr_test_key_btn" style="margin-left:6px;">
							<?php echo esc_html__( 'Test API Key', 'valuon-digital-receipts-for-woocommerce' ); ?>
						</button>
						<span id="valuon_dr_test_key_result" style="display:inline-block;margin-left:8px;font-weight:600;vertical-align:middle;">
							<?php if ( is_array( $shop_info ) && ! empty( $shop_info['shop_name'] ) ) : ?>
								<span style="color:#15803d;">
									<?php
									echo esc_html(
										sprintf(
											/* translators: 1: shop name, 2: shop currency */
											__( 'Connected: %1$s (%2$s)', 'valuon-digital-receipts-for-woocommerce' ),
											$shop_info['shop_name'],
											$shop_currency
										)
									);
									?>
								</span>
							<?php endif; ?>
						</span>
						<?php if ( $has_saved_key ) : ?>
							<br />
							<label style="display:inline-block;margin-top:6px;">
								<input
									type="checkbox"
									name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[clear_api_key]"
									value="1"
								/>
								<?php echo esc_html__( 'Remove saved API key', 'valuon-digital-receipts-for-woocommerce' ); ?>
							</label>
						<?php endif; ?>
						<p class="description">
							<?php echo esc_html__( 'Create a Shop API key in Valuon Business Panel → API & Integrations.', 'valuon-digital-receipts-for-woocommerce' ); ?>
						</p>
					</td>
				</tr>
				<tr>
					<th scope="row">
						<label for="valuon_dr_trigger_status"><?php echo esc_html__( 'Issue Receipt On', 'valuon-digital-receipts-for-woocommerce' ); ?></label>
					</th>
					<td>
						<select id="valuon_dr_trigger_status" name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[trigger_status]">
							<option value="processing_and_completed" <?php selected( $settings['trigger_status'], 'processing_and_completed' ); ?>>
								<?php echo esc_html__( 'Processing & Completed (Recommended)', 'valuon-digital-receipts-for-woocommerce' ); ?>
							</option>
							<option value="completed_only" <?php selected( $settings['trigger_status'], 'completed_only' ); ?>>
								<?php echo esc_html__( 'Completed Only', 'valuon-digital-receipts-for-woocommerce' ); ?>
							</option>
						</select>
					</td>
				</tr>
				<tr>
					<th scope="row">
						<label for="valuon_dr_default_warranty"><?php echo esc_html__( 'Default Warranty (months)', 'valuon-digital-receipts-for-woocommerce' ); ?></label>
					</th>
					<td>
						<input
							type="number"
							id="valuon_dr_default_warranty"
							name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[default_warranty_months]"
							value="<?php echo esc_attr( (string) $settings['default_warranty_months'] ); ?>"
							min="0"
							max="120"
							step="1"
							class="small-text"
						/>
						<p class="description">
							<?php echo esc_html__( 'Default warranty period applied to order items (0 to disable).', 'valuon-digital-receipts-for-woocommerce' ); ?>
						</p>
					</td>
				</tr>
				<tr>
					<th scope="row"><?php echo esc_html__( 'Customer Receipt Link', 'valuon-digital-receipts-for-woocommerce' ); ?></th>
					<td>
						<fieldset>
							<label>
								<input
									type="checkbox"
									name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[show_on_thankyou]"
									value="1"
									<?php checked( 1, (int) $settings['show_on_thankyou'] ); ?>
								/>
								<?php echo esc_html__( 'Show digital receipt button on the Order Confirmation (Thank You) page', 'valuon-digital-receipts-for-woocommerce' ); ?>
							</label>
							<br />
							<label>
								<input
									type="checkbox"
									name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[show_in_email]"
									value="1"
									<?php checked( 1, (int) $settings['show_in_email'] ); ?>
								/>
								<?php echo esc_html__( 'Include digital receipt link in WooCommerce customer order emails', 'valuon-digital-receipts-for-woocommerce' ); ?>
							</label>
						</fieldset>
					</td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
	</div>
	<?php
}

/**
 * Enqueue inline admin script for the "Test API Key" button on the plugin settings page.
 *
 * @param string $hook_suffix Current admin page hook suffix.
 */
add_action(
	'admin_enqueue_scripts',
	function ( $hook_suffix ) {
		if ( 'woocommerce_page_valuon-digital-receipts-for-woocommerce' !== $hook_suffix ) {
			return;
		}
		wp_register_script( 'valuon-dr-admin', '', array(), VALUON_DR_VERSION, true );
		wp_enqueue_script( 'valuon-dr-admin' );
		wp_localize_script(
			'valuon-dr-admin',
			'valuonDrAdmin',
			array(
				'ajaxUrl'      => admin_url( 'admin-ajax.php' ),
				'nonce'        => wp_create_nonce( 'valuon_dr_test_connection' ),
				'testingText'  => __( 'Testing…', 'valuon-digital-receipts-for-woocommerce' ),
				'mismatchText' => __( 'Warning: store currency mismatch!', 'valuon-digital-receipts-for-woocommerce' ),
				'failedText'   => __( 'Connection failed.', 'valuon-digital-receipts-for-woocommerce' ),
				'networkText'  => __( 'Network error while testing API key.', 'valuon-digital-receipts-for-woocommerce' ),
			)
		);
		$inline_js = <<<'JS'
(function() {
	var btn = document.getElementById('valuon_dr_test_key_btn');
	var input = document.getElementById('valuon_dr_api_key');
	var out = document.getElementById('valuon_dr_test_key_result');
	if (!btn || !out || typeof valuonDrAdmin === 'undefined') return;
	btn.addEventListener('click', function() {
		btn.disabled = true;
		out.textContent = valuonDrAdmin.testingText;
		out.style.color = '#64748b';
		var body = new URLSearchParams();
		body.append('action', 'valuon_dr_test_connection');
		body.append('nonce', valuonDrAdmin.nonce);
		body.append('api_key', input ? input.value.trim() : '');
		fetch(valuonDrAdmin.ajaxUrl, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
			body: body.toString()
		})
		.then(function(r) { return r.json(); })
		.then(function(res) {
			if (res && res.success && res.data) {
				var text = res.data.message || 'OK';
				if (res.data.currency_mismatch) {
					text += ' — ' + valuonDrAdmin.mismatchText;
					out.style.color = '#b45309';
				} else {
					out.style.color = '#15803d';
				}
				out.textContent = text;
			} else {
				out.style.color = '#b91c1c';
				out.textContent = (res && res.data && res.data.message) ? res.data.message : valuonDrAdmin.failedText;
			}
		})
		.catch(function() {
			out.style.color = '#b91c1c';
			out.textContent = valuonDrAdmin.networkText;
		})
		.finally(function() {
			btn.disabled = false;
		});
	});
})();
JS;
		wp_add_inline_script( 'valuon-dr-admin', $inline_js );
	}
);

/**
 * Normalize phone number to E.164 when possible using explicit prefix or billing country dial code.
 *
 * @param string $raw          Raw billing phone.
 * @param string $country_code ISO 3166-1 alpha-2 billing country code.
 * @return string
 */
function valuon_dr_normalize_phone( $raw, $country_code = '' ) {
	$cleaned = preg_replace( '/[^\d+]/', '', trim( (string) $raw ) );
	if ( empty( $cleaned ) ) {
		return '';
	}
	if ( '+' === substr( $cleaned, 0, 1 ) ) {
		return preg_match( '/^\+[1-9]\d{6,14}$/', $cleaned ) ? $cleaned : '';
	}
	if ( '00' === substr( $cleaned, 0, 2 ) ) {
		$candidate = '+' . substr( $cleaned, 2 );
		return preg_match( '/^\+[1-9]\d{6,14}$/', $candidate ) ? $candidate : '';
	}
	$dial_map = array(
		'EE' => '372', 'LV' => '371', 'LT' => '370', 'FI' => '358', 'SE' => '46', 'NO' => '47', 'DK' => '45',
		'DE' => '49',  'FR' => '33',  'ES' => '34',  'IT' => '39',  'NL' => '31', 'BE' => '32', 'AT' => '43',
		'CH' => '41',  'PL' => '48',  'CZ' => '420', 'SK' => '421', 'PT' => '351', 'IE' => '353', 'GB' => '44',
		'US' => '1',   'CA' => '1',   'RU' => '7',   'UA' => '380', 'KZ' => '7',  'GE' => '995', 'AM' => '374',
		'AU' => '61',  'NZ' => '64',
	);
	$cc = strtoupper( trim( (string) $country_code ) );
	if ( empty( $dial_map[ $cc ] ) ) {
		return '';
	}
	$dial  = $dial_map[ $cc ];
	$local = ltrim( $cleaned, '0' );
	if ( '' === $local ) {
		return '';
	}
	$candidate = ( 0 === strpos( $local, $dial ) && strlen( $local ) >= strlen( $dial ) + 6 )
		? '+' . $local
		: '+' . $dial . $local;
	return preg_match( '/^\+[1-9]\d{6,14}$/', $candidate ) ? $candidate : '';
}

/**
 * Resolve warranty months for an order line item, honoring per-product override (_valuon_warranty_months).
 *
 * @param WC_Order_Item_Product $item             Order product item.
 * @param int                   $default_warranty Fallback default warranty months.
 * @return int
 */
function valuon_dr_resolve_item_warranty_months( $item, $default_warranty ) {
	$product = $item->get_product();
	if ( $product ) {
		$raw = $product->get_meta( '_valuon_warranty_months', true );
		if ( '' === $raw && $product->is_type( 'variation' ) && $product->get_parent_id() ) {
			$parent = wc_get_product( $product->get_parent_id() );
			if ( $parent ) {
				$raw = $parent->get_meta( '_valuon_warranty_months', true );
			}
		}
		if ( '' !== $raw && null !== $raw && is_numeric( $raw ) ) {
			return min( 120, absint( $raw ) );
		}
	}
	return min( 120, absint( $default_warranty ) );
}

/**
 * Map a WooCommerce payment gateway ID to Valuon's payment_method enum.
 *
 * @param WC_Order $order WooCommerce order.
 * @return string One of: cash, bank_transfer, card, online, other.
 */
function valuon_dr_map_payment_method( $order ) {
	$gateway = strtolower( trim( (string) $order->get_payment_method() ) );
	if ( 'cod' === $gateway ) {
		return 'cash';
	}
	if ( 'bacs' === $gateway ) {
		return 'bank_transfer';
	}
	if ( 'cheque' === $gateway ) {
		return 'other';
	}
	if (
		false !== strpos( $gateway, 'card' ) ||
		false !== strpos( $gateway, 'stripe' ) ||
		false !== strpos( $gateway, 'square' ) ||
		false !== strpos( $gateway, 'adyen' )
	) {
		return 'card';
	}
	return 'online';
}

/**
 * Issue a Valuon receipt for a WooCommerce order.
 *
 * @param int $order_id WooCommerce order ID.
 * @return bool True if issued or already exists, false on error/skip.
 */
function valuon_dr_issue_receipt_for_order( $order_id ) {
	if ( ! function_exists( 'wc_get_order' ) ) {
		return false;
	}

	$settings = valuon_dr_get_settings();
	$api_key  = trim( (string) $settings['api_key'] );
	if ( empty( $api_key ) || 0 !== strpos( $api_key, 'vl_live_' ) ) {
		return false;
	}

	$order = wc_get_order( $order_id );
	if ( ! $order ) {
		return false;
	}

	// Avoid duplicate API calls if already issued for this order.
	if ( $order->get_meta( '_valuon_receipt_id', true ) ) {
		return true;
	}

	$default_warranty = absint( $settings['default_warranty_months'] );
	$items            = array();

	$positions = array();
	foreach ( $order->get_items() as $item ) {
		if ( ! is_a( $item, 'WC_Order_Item_Product' ) ) {
			continue;
		}
		$qty             = max( 1, (int) $item->get_quantity() );
		$line_net        = max( 0, (float) $item->get_total() );
		$line_tax        = max( 0, (float) $item->get_total_tax() );
		$unit_net        = round( $line_net / $qty, 4 );
		$vat_rate        = ( $line_net > 0 && $line_tax > 0 ) ? min( 100, round( ( $line_tax / $line_net ) * 100, 2 ) ) : 0;
		$warranty_months = valuon_dr_resolve_item_warranty_months( $item, $default_warranty );

		// v1 persists this zero-based position as receipt_items.sort_order.
		$positions[ $item->get_id() ] = count( $items );
		$items[] = array(
			'item_name'       => mb_substr( wp_strip_all_tags( (string) $item->get_name() ), 0, 200 ),
			'item_kind'       => 'product',
			'qty'             => $qty,
			'unit_price'      => $unit_net,
			'price_incl_vat'  => false,
			'vat_rate'        => $vat_rate,
			'warranty_months' => $warranty_months,
		);
	}

	// Include shipping methods so Valuon gross_total matches the WooCommerce order total.
	foreach ( $order->get_shipping_methods() as $shipping_item ) {
		if ( ! is_a( $shipping_item, 'WC_Order_Item_Shipping' ) ) {
			continue;
		}
		$ship_net = max( 0, (float) $shipping_item->get_total() );
		$ship_tax = max( 0, (float) $shipping_item->get_total_tax() );
		if ( $ship_net <= 0 && $ship_tax <= 0 ) {
			continue;
		}
		$ship_vat  = ( $ship_net > 0 && $ship_tax > 0 ) ? min( 100, round( ( $ship_tax / $ship_net ) * 100, 2 ) ) : 0;
		$ship_name = trim( wp_strip_all_tags( (string) $shipping_item->get_name() ) );
		if ( '' === $ship_name ) {
			$ship_name = __( 'Shipping', 'valuon-digital-receipts-for-woocommerce' );
		}
		$items[] = array(
			'item_name'       => mb_substr( $ship_name, 0, 200 ),
			'item_kind'       => 'service',
			'qty'             => 1,
			'unit_price'      => round( $ship_net, 4 ),
			'price_incl_vat'  => false,
			'vat_rate'        => $ship_vat,
			'warranty_months' => 0,
		);
	}

	// Include positive order fees (e.g. handling / COD fee) so totals reconcile accurately.
	foreach ( $order->get_fees() as $fee_item ) {
		if ( ! is_a( $fee_item, 'WC_Order_Item_Fee' ) ) {
			continue;
		}
		$fee_net = (float) $fee_item->get_total();
		$fee_tax = (float) $fee_item->get_total_tax();
		if ( $fee_net <= 0 ) {
			continue;
		}
		$fee_vat  = ( $fee_net > 0 && $fee_tax > 0 ) ? min( 100, round( ( $fee_tax / $fee_net ) * 100, 2 ) ) : 0;
		$fee_name = trim( wp_strip_all_tags( (string) $fee_item->get_name() ) );
		if ( '' === $fee_name ) {
			$fee_name = __( 'Fee', 'valuon-digital-receipts-for-woocommerce' );
		}
		$items[] = array(
			'item_name'       => mb_substr( $fee_name, 0, 200 ),
			'item_kind'       => 'service',
			'qty'             => 1,
			'unit_price'      => round( $fee_net, 4 ),
			'price_incl_vat'  => false,
			'vat_rate'        => $fee_vat,
			'warranty_months' => 0,
		);
	}

	if ( empty( $items ) ) {
		return false;
	}

	$payload = array(
		'external_order_id' => 'wc:' . $order->get_id(),
		'payment_method'    => valuon_dr_map_payment_method( $order ),
		'items'             => $items,
	);

	$email = sanitize_email( (string) $order->get_billing_email() );
	if ( ! empty( $email ) ) {
		$payload['customer_email'] = $email;
	}

	$phone = valuon_dr_normalize_phone( (string) $order->get_billing_phone(), (string) $order->get_billing_country() );
	if ( ! empty( $phone ) ) {
		$payload['customer_phone'] = $phone;
	}

	$paid_date = $order->get_date_paid() ? $order->get_date_paid() : $order->get_date_created();
	if ( $paid_date ) {
		$payload['purchase_date'] = $paid_date->date( 'c' );
	}

	$response = wp_remote_post(
		VALUON_DR_API_BASE,
		array(
			'timeout' => 12,
			'headers' => array(
				'Authorization'   => 'Bearer ' . $api_key,
				'Content-Type'    => 'application/json',
				'Idempotency-Key' => 'wc-order-' . $order->get_id(),
			),
			'body'    => wp_json_encode( $payload ),
		)
	);

	if ( is_wp_error( $response ) ) {
		$err_msg = sanitize_text_field( $response->get_error_message() );
		$order->update_meta_data( '_valuon_last_error', $err_msg );
		$order->save();
		$order->add_order_note(
			sprintf(
				/* translators: %s: error message */
				__( 'Valuon receipt failed: %s', 'valuon-digital-receipts-for-woocommerce' ),
				$err_msg
			)
		);
		return false;
	}

	$code = (int) wp_remote_retrieve_response_code( $response );
	$data = json_decode( (string) wp_remote_retrieve_body( $response ), true );

	if ( $code >= 200 && $code < 300 && ! empty( $data['id'] ) ) {
		// A replay may refer to a different ordering. Never infer its positions.
		if ( 201 === $code && empty( $data['idempotent_replay'] ) ) {
			$order->update_meta_data( '_valuon_line_positions', $positions );
		}
		$order->update_meta_data( '_valuon_receipt_id', sanitize_text_field( (string) $data['id'] ) );
		if ( ! empty( $data['receipt_number'] ) ) {
			$order->update_meta_data( '_valuon_receipt_number', absint( $data['receipt_number'] ) );
		}
		if ( ! empty( $data['verify_url'] ) ) {
			$order->update_meta_data( '_valuon_verify_url', esc_url_raw( (string) $data['verify_url'] ) );
		}
		if ( ! empty( $data['claim_url'] ) ) {
			$order->update_meta_data( '_valuon_claim_url', esc_url_raw( (string) $data['claim_url'] ) );
		}
		$order->update_meta_data(
			'_valuon_lifecycle_status',
			! empty( $data['lifecycle_status'] ) ? sanitize_text_field( (string) $data['lifecycle_status'] ) : 'active'
		);
		$order->delete_meta_data( '_valuon_last_error' );
		$order->save();

		$order->add_order_note(
			sprintf(
				/* translators: %s: Valuon receipt number */
				__( 'Valuon digital receipt #RCP-%s issued.', 'valuon-digital-receipts-for-woocommerce' ),
				isset( $data['receipt_number'] ) ? (string) absint( $data['receipt_number'] ) : ''
			)
		);
		return true;
	} else {
		$err_msg = ! empty( $data['error'] ) ? sanitize_text_field( (string) $data['error'] ) : ( 'HTTP ' . $code );
		$order->update_meta_data( '_valuon_last_error', $err_msg );
		$order->save();
		$order->add_order_note(
			sprintf(
				/* translators: %s: error code */
				__( 'Valuon receipt error: %s', 'valuon-digital-receipts-for-woocommerce' ),
				$err_msg
			)
		);
		return false;
	}
}

/**
 * Sync refund or cancellation to Valuon.
 *
 * @param int        $order_id WooCommerce order ID.
 * @param string     $action   Either 'refund' or 'void'.
 * @param string     $reason   Lifecycle reason.
 * @param array|null $items    Optional partial refund items array (each with item_id & qty).
 * @param int        $refund_id Original WooCommerce refund ID, if partial.
 */
function valuon_dr_sync_lifecycle( $order_id, $action, $reason, $items = null, $refund_id = 0 ) {
	if ( ! function_exists( 'wc_get_order' ) ) {
		return;
	}
	$settings = valuon_dr_get_settings();
	$api_key  = trim( (string) $settings['api_key'] );
	if ( empty( $api_key ) ) {
		return;
	}
	$order = wc_get_order( $order_id );
	if ( ! $order || ! $order->get_meta( '_valuon_receipt_id', true ) ) {
		return;
	}

	$body = array(
		'external_order_id' => 'wc:' . $order->get_id(),
		'reason'            => $reason,
	);
	if ( 'refund' === $action ) {
		$body['receipt_id']      = (string) $order->get_meta( '_valuon_receipt_id', true );
		$body['refund_event_id'] = $refund_id ? 'wc:refund:' . $refund_id : 'wc:full:' . $order->get_id();
	}
	if ( 'refund' === $action && is_array( $items ) && ! empty( $items ) ) {
		$body['items']      = $items;
	}

	$endpoint = VALUON_DR_API_BASE . '/' . ( 'void' === $action ? 'void' : 'refund' );
	$response = wp_remote_post(
		$endpoint,
		array(
			'timeout' => 10,
			'headers' => array(
				'Authorization' => 'Bearer ' . $api_key,
				'Content-Type'  => 'application/json',
			),
			'body'    => wp_json_encode( $body ),
		)
	);

	if ( is_wp_error( $response ) ) {
		$order->add_order_note(
			sprintf(
				/* translators: 1: action, 2: error message */
				__( 'Valuon %1$s sync failed: %2$s', 'valuon-digital-receipts-for-woocommerce' ),
				$action,
				$response->get_error_message()
			)
		);
		return;
	}

	$code = (int) wp_remote_retrieve_response_code( $response );
	$data = json_decode( (string) wp_remote_retrieve_body( $response ), true );
	$err  = ! empty( $data['error'] ) ? (string) $data['error'] : ( 'HTTP ' . $code );

	if ( $code >= 200 && $code < 300 ) {
		if ( ! empty( $data['idempotent_replay'] ) ) {
			// A later refund may already have changed the order status.
			return true;
		}
		$new_status = isset( $data['lifecycle_status'] ) ? sanitize_text_field( (string) $data['lifecycle_status'] ) : ( 'void' === $action ? 'voided' : 'refunded' );
		$order->update_meta_data( '_valuon_lifecycle_status', $new_status );
		$order->delete_meta_data( '_valuon_last_error' );
		$order->save();
		$order->add_order_note(
			sprintf(
				/* translators: %s: lifecycle action */
				__( 'Valuon digital receipt updated (%s).', 'valuon-digital-receipts-for-woocommerce' ),
				$new_status
			)
		);
		return true;
	}

	// Only fall back to refund when void is rejected due to >24h void window or prior partial refund.
	if (
		'void' === $action &&
		( false !== strpos( $err, 'VOID_WINDOW_EXPIRED' ) || false !== strpos( $err, 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND' ) )
	) {
		valuon_dr_sync_lifecycle( $order_id, 'refund', $reason );
		return;
	}

	if ( false === strpos( $err, 'RECEIPT_ALREADY_CLOSED' ) ) {
		$order->add_order_note(
			sprintf(
				/* translators: 1: action, 2: error code */
				__( 'Valuon %1$s sync error: %2$s', 'valuon-digital-receipts-for-woocommerce' ),
				$action,
				sanitize_text_field( $err )
			)
		);
	}
}

/**
 * Resolve the entire refund or decline it. Only legacy receipts without a
 * position map may use a unique exact name, including the variation suffix.
 */
function valuon_dr_match_refund_lines( $lines, $items, $positions ) {
	$legacy = '' === $positions;
	$result = array();
	foreach ( $lines as $line ) {
		$id = $line['line_id'];
		if ( ! $legacy && ( ! is_array( $positions ) || ! $id || ! isset( $positions[ $id ] ) ) ) {
			return array();
		}
		$match = null;
		foreach ( $items as $item ) {
			if ( 'product' !== ( $item['item_kind'] ?? 'product' ) ) {
				continue;
			}
			if ( $legacy ) {
				if ( '' === $line['name'] || strtolower( trim( (string) ( $item['item_name'] ?? '' ) ) ) !== $line['name'] ) {
					continue;
				}
			} elseif ( ! isset( $item['sort_order'] ) || (int) $item['sort_order'] !== (int) $positions[ $id ] ) {
				continue;
			}
			if ( null !== $match || empty( $item['id'] ) ) {
				return array();
			}
			$match = $item;
		}
		if ( null === $match ) {
			return array();
		}
		$key = (string) $match['id'];
		$qty = ( $result[ $key ]['qty'] ?? 0 ) + $line['qty'];
		if ( $qty > (int) $match['qty'] - (int) ( $match['refunded_qty'] ?? 0 ) ) {
			return array();
		}
		$result[ $key ] = array( 'item_id' => $key, 'qty' => $qty );
	}
	return array_values( $result );
}

/**
 * Sync a WooCommerce partial refund (line-item level) to Valuon.
 *
 * @param int $order_id  WooCommerce order ID.
 * @param int $refund_id WooCommerce refund ID.
 */
function valuon_dr_sync_partial_refund( $order_id, $refund_id ) {
	if ( ! function_exists( 'wc_get_order' ) ) {
		return;
	}
	$settings = valuon_dr_get_settings();
	$api_key  = trim( (string) $settings['api_key'] );
	if ( empty( $api_key ) ) {
		return;
	}
	$order  = wc_get_order( $order_id );
	$refund = wc_get_order( $refund_id );
	if ( ! $order || ! $refund || ! $order->get_meta( '_valuon_receipt_id', true ) ) {
		return;
	}

	if ( (int) $refund->get_parent_id() !== (int) $order_id || $refund->get_meta( '_valuon_refund_synced', true ) ) {
		return;
	}
	$refund_lines = array();
	foreach ( $refund->get_items() as $item ) {
		if ( ! is_a( $item, 'WC_Order_Item_Product' ) ) {
			continue;
		}
		$qty = abs( (int) $item->get_quantity() );
		if ( $qty <= 0 ) {
			continue;
		}
		$name = strtolower( trim( mb_substr( wp_strip_all_tags( (string) $item->get_name() ), 0, 200 ) ) );
		$refund_lines[] = array(
			'line_id' => (int) $item->get_meta( '_refunded_item_id', true ),
			'name'    => $name,
			'qty'     => $qty,
		);
	}

	// Shipping-only or goodwill partial refund with no refunded products: keep warranties intact.
	if ( empty( $refund_lines ) ) {
		return;
	}

	$lookup_url = add_query_arg(
		array( 'id' => $order->get_meta( '_valuon_receipt_id', true ) ),
		VALUON_DR_API_BASE
	);
	$lookup_res = wp_remote_get(
		$lookup_url,
		array(
			'timeout' => 10,
			'headers' => array(
				'Authorization' => 'Bearer ' . $api_key,
			),
		)
	);
	if ( is_wp_error( $lookup_res ) || (int) wp_remote_retrieve_response_code( $lookup_res ) >= 300 ) {
		$err_detail = is_wp_error( $lookup_res )
			? $lookup_res->get_error_message()
			: ( 'HTTP ' . (int) wp_remote_retrieve_response_code( $lookup_res ) );
		$order->add_order_note(
			sprintf(
				/* translators: %s: error detail */
				__( 'Valuon partial refund sync failed (receipt lookup error: %s).', 'valuon-digital-receipts-for-woocommerce' ),
				sanitize_text_field( $err_detail )
			)
		);
		return;
	}

	$receipt_data = json_decode( (string) wp_remote_retrieve_body( $lookup_res ), true );
	$db_items     = isset( $receipt_data['items'] ) && is_array( $receipt_data['items'] ) ? $receipt_data['items'] : array();
	if ( empty( $db_items ) ) {
		$order->add_order_note( __( 'Valuon partial refund sync skipped: receipt has no items.', 'valuon-digital-receipts-for-woocommerce' ) );
		return;
	}

	$positions = $order->get_meta( '_valuon_line_positions', true );
	$matched_items = valuon_dr_match_refund_lines( $refund_lines, $db_items, $positions );
	if ( empty( $matched_items ) || ( $receipt_data['id'] ?? '' ) !== $order->get_meta( '_valuon_receipt_id', true ) ) {
		$order->add_order_note( __( 'Valuon partial refund not sent. Check the original receipt, item mapping and remaining quantities manually.', 'valuon-digital-receipts-for-woocommerce' ) );
		return;
	}

	$reason = trim( (string) $refund->get_reason() );
	if ( '' === $reason ) {
		$reason = 'Partially refunded in WooCommerce';
	}
	if ( valuon_dr_sync_lifecycle( $order_id, 'refund', $reason, $matched_items, $refund->get_id() ) ) {
		$refund->update_meta_data( '_valuon_refund_synced', 'yes' );
		$refund->save_meta_data();
	}
}

add_action(
	'woocommerce_order_status_processing',
	function ( $order_id ) {
		$settings = valuon_dr_get_settings();
		if ( 'processing_and_completed' === $settings['trigger_status'] ) {
			valuon_dr_issue_receipt_for_order( $order_id );
		}
	},
	5
);

add_action(
	'woocommerce_order_status_completed',
	function ( $order_id ) {
		valuon_dr_issue_receipt_for_order( $order_id );
	},
	5
);

add_action(
	'woocommerce_order_status_refunded',
	function ( $order_id ) {
		valuon_dr_sync_lifecycle( $order_id, 'refund', 'Order refunded in WooCommerce' );
	},
	20
);

add_action(
	'woocommerce_order_partially_refunded',
	function ( $order_id, $refund_id ) {
		valuon_dr_sync_partial_refund( $order_id, $refund_id );
	},
	20,
	2
);

add_action(
	'woocommerce_order_status_cancelled',
	function ( $order_id ) {
		valuon_dr_sync_lifecycle( $order_id, 'void', 'Order cancelled in WooCommerce' );
	},
	20
);

/**
 * Show verified digital receipt button on the WooCommerce Thank You page.
 */
add_action(
	'woocommerce_thankyou',
	function ( $order_id ) {
		$settings = valuon_dr_get_settings();
		if ( empty( $settings['show_on_thankyou'] ) || ! function_exists( 'wc_get_order' ) ) {
			return;
		}
		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			return;
		}
		$receipt_url = $order->get_meta( '_valuon_claim_url', true );
		if ( empty( $receipt_url ) ) {
			$receipt_url = $order->get_meta( '_valuon_verify_url', true );
		}
		if ( empty( $receipt_url ) ) {
			return;
		}
		$receipt_num = $order->get_meta( '_valuon_receipt_number', true );
		?>
		<section class="valuon-dr-thankyou-box" style="margin:20px 0;padding:16px 20px;border:1px solid #e2e8f0;border-radius:12px;">
			<h2 style="margin:0 0 8px;font-size:1.1em;"><?php echo esc_html__( 'Verified Digital Receipt & Warranty', 'valuon-digital-receipts-for-woocommerce' ); ?></h2>
			<p style="margin:0 0 12px;">
				<?php
				echo esc_html(
					$receipt_num
						? sprintf(
							/* translators: %s: receipt number */
							__( 'Your signed digital receipt #RCP-%s is ready in Valuon.', 'valuon-digital-receipts-for-woocommerce' ),
							(string) absint( $receipt_num )
						)
						: __( 'Your signed digital receipt is ready in Valuon.', 'valuon-digital-receipts-for-woocommerce' )
				);
				?>
			</p>
			<a href="<?php echo esc_url( $receipt_url ); ?>" target="_blank" rel="noopener noreferrer" class="button alt">
				<?php echo esc_html__( 'Open Digital Receipt', 'valuon-digital-receipts-for-woocommerce' ); ?>
			</a>
		</section>
		<?php
	},
	25
);

/**
 * Include digital receipt link inside WooCommerce customer order emails.
 */
add_action(
	'woocommerce_email_after_order_table',
	function ( $order, $sent_to_admin, $plain_text ) {
		if ( $sent_to_admin ) {
			return;
		}
		$settings = valuon_dr_get_settings();
		if ( empty( $settings['show_in_email'] ) || ! is_a( $order, 'WC_Order' ) ) {
			return;
		}
		$receipt_url = $order->get_meta( '_valuon_claim_url', true );
		if ( empty( $receipt_url ) ) {
			$receipt_url = $order->get_meta( '_valuon_verify_url', true );
		}
		if ( empty( $receipt_url ) ) {
			return;
		}
		if ( $plain_text ) {
			echo "\n" . esc_html__( 'Digital Receipt & Warranty (Valuon):', 'valuon-digital-receipts-for-woocommerce' ) . ' ' . esc_url_raw( $receipt_url ) . "\n";
		} else {
			echo '<p style="margin:16px 0;"><strong>' . esc_html__( 'Verified Digital Receipt & Warranty:', 'valuon-digital-receipts-for-woocommerce' ) . '</strong> <a href="' . esc_url( $receipt_url ) . '" target="_blank" rel="noopener noreferrer">' . esc_html__( 'View receipt in Valuon', 'valuon-digital-receipts-for-woocommerce' ) . '</a></p>';
		}
	},
	20,
	3
);

/**
 * Product-level warranty override field (_valuon_warranty_months) in Product Data → General.
 */
add_action(
	'woocommerce_product_options_general_product_data',
	function () {
		$settings = valuon_dr_get_settings();
		$default  = absint( $settings['default_warranty_months'] );
		echo '<div class="options_group">';
		woocommerce_wp_text_input(
			array(
				'id'                => '_valuon_warranty_months',
				'label'             => __( 'Valuon Warranty (months)', 'valuon-digital-receipts-for-woocommerce' ),
				'placeholder'       => sprintf(
					/* translators: %d: default warranty months */
					__( 'Default (%d months)', 'valuon-digital-receipts-for-woocommerce' ),
					$default
				),
				'description'       => __( 'Override the default Valuon warranty period for this product (0–120 months). Leave blank to use the global plugin default.', 'valuon-digital-receipts-for-woocommerce' ),
				'desc_tip'          => true,
				'type'              => 'number',
				'custom_attributes' => array(
					'min'  => '0',
					'max'  => '120',
					'step' => '1',
				),
			)
		);
		echo '</div>';
	}
);

add_action(
	'woocommerce_process_product_meta',
	function ( $post_id ) {
		if (
			empty( $_POST['woocommerce_meta_nonce'] ) ||
			! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['woocommerce_meta_nonce'] ) ), 'woocommerce_save_data' )
		) {
			return;
		}
		if ( ! isset( $_POST['_valuon_warranty_months'] ) ) {
			return;
		}
		$product = function_exists( 'wc_get_product' ) ? wc_get_product( $post_id ) : null;
		if ( ! $product ) {
			return;
		}
		$raw = trim( sanitize_text_field( wp_unslash( $_POST['_valuon_warranty_months'] ) ) );
		if ( '' === $raw ) {
			$product->delete_meta_data( '_valuon_warranty_months' );
		} else {
			$product->update_meta_data( '_valuon_warranty_months', min( 120, absint( $raw ) ) );
		}
		$product->save();
	}
);

/**
 * Register Valuon Digital Receipt meta-box on WooCommerce Order edit screen (HPOS + Legacy).
 */
add_action(
	'add_meta_boxes',
	function () {
		$screens = array( 'shop_order' );
		if ( function_exists( 'wc_get_page_screen_id' ) ) {
			$hpos_screen = wc_get_page_screen_id( 'shop-order' );
			if ( $hpos_screen && ! in_array( $hpos_screen, $screens, true ) ) {
				$screens[] = $hpos_screen;
			}
		}
		foreach ( $screens as $screen ) {
			add_meta_box(
				'valuon_dr_order_metabox',
				__( 'Valuon Digital Receipt', 'valuon-digital-receipts-for-woocommerce' ),
				'valuon_dr_render_order_metabox',
				$screen,
				'side',
				'default'
			);
		}
	}
);

/**
 * Render Valuon Digital Receipt order meta-box.
 *
 * @param WP_Post|WC_Order $post_or_order Order object (HPOS) or WP_Post (legacy).
 */
function valuon_dr_render_order_metabox( $post_or_order ) {
	if ( ! function_exists( 'wc_get_order' ) ) {
		return;
	}
	$order = ( $post_or_order instanceof WC_Order ) ? $post_or_order : wc_get_order( $post_or_order->ID );
	if ( ! $order ) {
		return;
	}

	$receipt_id     = (string) $order->get_meta( '_valuon_receipt_id', true );
	$receipt_num    = $order->get_meta( '_valuon_receipt_number', true );
	$verify_url     = (string) $order->get_meta( '_valuon_verify_url', true );
	$claim_url      = (string) $order->get_meta( '_valuon_claim_url', true );
	$lifecycle      = (string) $order->get_meta( '_valuon_lifecycle_status', true );
	$last_error     = (string) $order->get_meta( '_valuon_last_error', true );
	$open_url       = $verify_url ? $verify_url : $claim_url;

	if ( '' !== $receipt_id ) {
		$status_labels = array(
			'active'             => array( __( 'Issued (Active)', 'valuon-digital-receipts-for-woocommerce' ), '#15803d', '#dcfce7' ),
			'partially_refunded' => array( __( 'Partially Refunded', 'valuon-digital-receipts-for-woocommerce' ), '#b45309', '#fef3c7' ),
			'refunded'           => array( __( 'Refunded', 'valuon-digital-receipts-for-woocommerce' ), '#b91c1c', '#fee2e2' ),
			'voided'             => array( __( 'Voided', 'valuon-digital-receipts-for-woocommerce' ), '#64748b', '#f1f5f9' ),
		);
		$badge = isset( $status_labels[ $lifecycle ] ) ? $status_labels[ $lifecycle ] : $status_labels['active'];
		?>
		<p style="margin:0 0 8px;">
			<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;color:<?php echo esc_attr( $badge[1] ); ?>;background:<?php echo esc_attr( $badge[2] ); ?>;">
				<?php echo esc_html( $badge[0] ); ?>
			</span>
		</p>
		<?php if ( $receipt_num ) : ?>
			<p style="margin:0 0 8px;">
				<strong><?php echo esc_html__( 'Receipt:', 'valuon-digital-receipts-for-woocommerce' ); ?></strong>
				<code>#RCP-<?php echo esc_html( (string) absint( $receipt_num ) ); ?></code>
			</p>
		<?php endif; ?>
		<?php if ( '' !== $open_url ) : ?>
			<p style="margin:0;">
				<a href="<?php echo esc_url( $open_url ); ?>" target="_blank" rel="noopener noreferrer" class="button button-secondary" style="width:100%;text-align:center;">
					<?php echo esc_html__( 'Open Verified Receipt', 'valuon-digital-receipts-for-woocommerce' ); ?>
				</a>
			</p>
		<?php endif; ?>
		<?php
	} else {
		$issue_url = wp_nonce_url(
			add_query_arg(
				array(
					'action'   => 'valuon_dr_issue_order',
					'order_id' => $order->get_id(),
				),
				admin_url( 'admin-post.php' )
			),
			'valuon_dr_issue_order_' . $order->get_id()
		);
		?>
		<p style="margin:0 0 8px;color:#64748b;">
			<?php echo esc_html__( 'No digital receipt has been issued for this order yet.', 'valuon-digital-receipts-for-woocommerce' ); ?>
		</p>
		<?php if ( '' !== $last_error ) : ?>
			<p style="margin:0 0 10px;padding:6px 8px;background:#fef2f2;border-left:3px solid #dc2626;color:#991b1b;font-size:12px;">
				<strong><?php echo esc_html__( 'Last error:', 'valuon-digital-receipts-for-woocommerce' ); ?></strong>
				<?php echo esc_html( $last_error ); ?>
			</p>
		<?php endif; ?>
		<p style="margin:0;">
			<a href="<?php echo esc_url( $issue_url ); ?>" class="button button-primary" style="width:100%;text-align:center;">
				<?php
				echo esc_html(
					'' !== $last_error
						? __( 'Retry Issuing Receipt', 'valuon-digital-receipts-for-woocommerce' )
						: __( 'Issue Digital Receipt', 'valuon-digital-receipts-for-woocommerce' )
				);
				?>
			</a>
		</p>
		<?php
	}
}

/**
 * Admin action: manually issue or retry issuing a Valuon receipt from the order meta-box.
 */
add_action(
	'admin_post_valuon_dr_issue_order',
	function () {
		$order_id = isset( $_GET['order_id'] ) ? absint( $_GET['order_id'] ) : 0;
		if ( ! $order_id || ! current_user_can( 'edit_shop_orders' ) ) {
			wp_die( esc_html__( 'You do not have permission to perform this action.', 'valuon-digital-receipts-for-woocommerce' ), 403 );
		}
		check_admin_referer( 'valuon_dr_issue_order_' . $order_id );

		valuon_dr_issue_receipt_for_order( $order_id );

		$order    = function_exists( 'wc_get_order' ) ? wc_get_order( $order_id ) : null;
		$redirect = ( $order && method_exists( $order, 'get_edit_order_url' ) )
			? $order->get_edit_order_url()
			: admin_url( 'post.php?post=' . $order_id . '&action=edit' );

		wp_safe_redirect( $redirect );
		exit;
	}
);
