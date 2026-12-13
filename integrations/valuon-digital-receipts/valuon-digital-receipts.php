<?php
/**
 * Plugin Name:       Valuon Digital Receipts for WooCommerce
 * Plugin URI:        https://valuon.online/docs
 * Description:       Automatically issue cryptographically signed (Ed25519) digital receipts and warranties for WooCommerce orders via Valuon, with automatic refund/void sync and buyer receipt links.
 * Version:           1.0.0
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

define( 'VALUON_DR_VERSION', '1.0.0' );
define( 'VALUON_DR_API_BASE', 'https://valuon.online/api/v1/receipts' );
define( 'VALUON_DR_OPTION_KEY', 'valuon_dr_settings' );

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
	$clean = array();
	$clean['api_key'] = isset( $input['api_key'] ) ? sanitize_text_field( wp_unslash( $input['api_key'] ) ) : '';

	$allowed_triggers = array( 'processing_and_completed', 'completed_only' );
	$trigger          = isset( $input['trigger_status'] ) ? sanitize_text_field( wp_unslash( $input['trigger_status'] ) ) : 'processing_and_completed';
	$clean['trigger_status'] = in_array( $trigger, $allowed_triggers, true ) ? $trigger : 'processing_and_completed';

	$warranty = isset( $input['default_warranty_months'] ) ? absint( $input['default_warranty_months'] ) : 24;
	$clean['default_warranty_months'] = min( 120, $warranty );

	$clean['show_on_thankyou'] = ! empty( $input['show_on_thankyou'] ) ? 1 : 0;
	$clean['show_in_email']    = ! empty( $input['show_in_email'] ) ? 1 : 0;

	return $clean;
}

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
	$settings = valuon_dr_get_settings();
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

		<form method="post" action="options.php">
			<?php settings_fields( 'valuon_dr_settings_group' ); ?>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row">
						<label for="valuon_dr_api_key"><?php echo esc_html__( 'Shop API Key', 'valuon-digital-receipts-for-woocommerce' ); ?></label>
					</th>
					<td>
						<input
							type="password"
							id="valuon_dr_api_key"
							name="<?php echo esc_attr( VALUON_DR_OPTION_KEY ); ?>[api_key]"
							value="<?php echo esc_attr( $settings['api_key'] ); ?>"
							class="regular-text"
							autocomplete="off"
							placeholder="vl_live_..."
						/>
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
 * Normalize phone number to E.164 when possible.
 *
 * @param string $raw Raw billing phone.
 * @return string
 */
function valuon_dr_normalize_phone( $raw ) {
	$cleaned = preg_replace( '/[^\d+]/', '', trim( (string) $raw ) );
	if ( empty( $cleaned ) ) {
		return '';
	}
	if ( '+' !== substr( $cleaned, 0, 1 ) ) {
		$cleaned = '+' . $cleaned;
	}
	return preg_match( '/^\+[1-9]\d{6,14}$/', $cleaned ) ? $cleaned : '';
}

/**
 * Issue a Valuon receipt for a WooCommerce order.
 *
 * @param int $order_id WooCommerce order ID.
 */
function valuon_dr_issue_receipt_for_order( $order_id ) {
	if ( ! function_exists( 'wc_get_order' ) ) {
		return;
	}

	$settings = valuon_dr_get_settings();
	$api_key  = trim( (string) $settings['api_key'] );
	if ( empty( $api_key ) || 0 !== strpos( $api_key, 'vl_live_' ) ) {
		return;
	}

	$order = wc_get_order( $order_id );
	if ( ! $order ) {
		return;
	}

	// Avoid duplicate API calls if already issued for this order.
	if ( $order->get_meta( '_valuon_receipt_id', true ) ) {
		return;
	}

	$default_warranty = absint( $settings['default_warranty_months'] );
	$items            = array();

	foreach ( $order->get_items() as $item ) {
		if ( ! is_a( $item, 'WC_Order_Item_Product' ) ) {
			continue;
		}
		$qty      = max( 1, (int) $item->get_quantity() );
		$line_net = max( 0, (float) $item->get_total() );
		$line_tax = max( 0, (float) $item->get_total_tax() );
		$unit_net = round( $line_net / $qty, 4 );
		$vat_rate = ( $line_net > 0 && $line_tax > 0 ) ? min( 100, round( ( $line_tax / $line_net ) * 100, 2 ) ) : 0;

		$items[] = array(
			'item_name'       => mb_substr( wp_strip_all_tags( (string) $item->get_name() ), 0, 200 ),
			'qty'             => $qty,
			'unit_price'      => $unit_net,
			'price_incl_vat'  => false,
			'vat_rate'        => $vat_rate,
			'warranty_months' => $default_warranty,
		);
	}

	if ( empty( $items ) ) {
		return;
	}

	$payload = array(
		'external_order_id' => 'wc:' . $order->get_id(),
		'payment_method'    => 'online',
		'items'             => $items,
	);

	$email = sanitize_email( (string) $order->get_billing_email() );
	if ( ! empty( $email ) ) {
		$payload['customer_email'] = $email;
	}

	$phone = valuon_dr_normalize_phone( (string) $order->get_billing_phone() );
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
		$order->add_order_note(
			sprintf(
				/* translators: %s: error message */
				__( 'Valuon receipt failed: %s', 'valuon-digital-receipts-for-woocommerce' ),
				$response->get_error_message()
			)
		);
		return;
	}

	$code = (int) wp_remote_retrieve_response_code( $response );
	$data = json_decode( (string) wp_remote_retrieve_body( $response ), true );

	if ( $code >= 200 && $code < 300 && ! empty( $data['id'] ) ) {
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
		$order->save();

		$order->add_order_note(
			sprintf(
				/* translators: %s: Valuon receipt number */
				__( 'Valuon digital receipt #RCP-%s issued.', 'valuon-digital-receipts-for-woocommerce' ),
				isset( $data['receipt_number'] ) ? (string) absint( $data['receipt_number'] ) : ''
			)
		);
	} else {
		$err_msg = ! empty( $data['error'] ) ? sanitize_text_field( (string) $data['error'] ) : ( 'HTTP ' . $code );
		$order->add_order_note(
			sprintf(
				/* translators: %s: error code */
				__( 'Valuon receipt error: %s', 'valuon-digital-receipts-for-woocommerce' ),
				$err_msg
			)
		);
	}
}

/**
 * Sync refund or cancellation to Valuon.
 *
 * @param int    $order_id WooCommerce order ID.
 * @param string $action   Either 'refund' or 'void'.
 * @param string $reason   Lifecycle reason.
 */
function valuon_dr_sync_lifecycle( $order_id, $action, $reason ) {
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

	$endpoint = VALUON_DR_API_BASE . '/' . ( 'void' === $action ? 'void' : 'refund' );
	$response = wp_remote_post(
		$endpoint,
		array(
			'timeout' => 10,
			'headers' => array(
				'Authorization' => 'Bearer ' . $api_key,
				'Content-Type'  => 'application/json',
			),
			'body'    => wp_json_encode(
				array(
					'external_order_id' => 'wc:' . $order->get_id(),
					'reason'            => $reason,
				)
			),
		)
	);

	// Fallback to refund if void window (>24h) has expired.
	if ( 'void' === $action && ! is_wp_error( $response ) && (int) wp_remote_retrieve_response_code( $response ) >= 400 ) {
		valuon_dr_sync_lifecycle( $order_id, 'refund', $reason );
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
	20
);

add_action(
	'woocommerce_order_status_completed',
	function ( $order_id ) {
		valuon_dr_issue_receipt_for_order( $order_id );
	},
	20
);

add_action(
	'woocommerce_order_status_refunded',
	function ( $order_id ) {
		valuon_dr_sync_lifecycle( $order_id, 'refund', 'Order refunded in WooCommerce' );
	},
	20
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
