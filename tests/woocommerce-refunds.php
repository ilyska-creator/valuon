<?php
// Run with php tests/woocommerce-refunds.php, without WordPress or a network.
define( 'ABSPATH', __DIR__ );
function add_action() {}
function add_filter() {}
function plugin_basename( $file ) { return basename( $file ); }
require __DIR__ . '/../integrations/valuon-digital-receipts/valuon-digital-receipts.php';

function check_match( $expected, $lines, $items, $positions ) {
	if ( $expected !== valuon_dr_match_refund_lines( $lines, $items, $positions ) ) {
		throw new RuntimeException( 'Refund mismatch at test line ' . debug_backtrace()[0]['line'] );
	}
}

$items = array(
	array( 'id' => 'b', 'sort_order' => 1, 'item_name' => 'Phone - Black', 'qty' => 2, 'refunded_qty' => 1 ),
	array( 'id' => 'a', 'sort_order' => 0, 'item_name' => 'Phone - White', 'qty' => 1 ),
);
$line = array( 'line_id' => 7, 'name' => 'phone - black', 'qty' => 1 );
$other = array( 'line_id' => 8, 'name' => 'phone - red', 'qty' => 1 );
$expected = array( array( 'item_id' => 'b', 'qty' => 1 ) );
check_match( $expected, array( $line ), $items, '' );
check_match( array(), array( $other ), $items, '' );
check_match( array(), array( $line, $other ), $items, '' );
check_match( $expected, array( $other ), $items, array( 8 => 1 ) );
check_match( array(), array( $line ), $items, array( 8 => 1 ) );
check_match( array(), array( $line, $line ), $items, array( 7 => 1 ) );
$items[1]['item_name'] = 'Phone - Black';
check_match( array(), array( $line ), $items, '' );
check_match( $expected, array( $line ), $items, array( 7 => 1 ) );
check_match( array( array( 'item_id' => 'a', 'qty' => 1 ) ), array( $line ), $items, array( 7 => 0 ) );
echo "Refund tests passed\n";

// Simulate a lost HTTP response followed by re-delivery of the same event.
function get_option() { return array( 'api_key' => 'fixture' ); }
function wp_parse_args( $saved, $defaults ) { return $saved + $defaults; }
function wc_get_order() {
	return new class {
		function get_meta() { return 'receipt-fixture'; }
		function get_id() { return 48; }
	};
}
function wp_json_encode( $value ) { return json_encode( $value ); }
function wp_remote_post( $url, $args ) {
	global $sent;
	$sent[] = json_decode( $args['body'], true );
	return array();
}
function is_wp_error() { return false; }
function wp_remote_retrieve_response_code() { return 200; }
function wp_remote_retrieve_body() { return '{"ok":true,"idempotent_replay":true}'; }
$sent = array();
foreach ( array( 7, 7, 8 ) as $id ) {
	valuon_dr_sync_lifecycle( 48, 'refund', 'Test', $expected, $id );
}
valuon_dr_sync_lifecycle( 48, 'refund', 'Full' );
if ( array_column( $sent, 'refund_event_id' ) !== array( 'wc:refund:7', 'wc:refund:7', 'wc:refund:8', 'wc:full:48' ) ) {
	throw new RuntimeException( 'Refund event IDs are not stable' );
}
echo "Event tests passed\n";
