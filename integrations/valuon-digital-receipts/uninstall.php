<?php
/**
 * Uninstall cleanup for Valuon Digital Receipts for WooCommerce.
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'valuon_dr_settings' );
delete_transient( 'valuon_dr_shop_info' );
