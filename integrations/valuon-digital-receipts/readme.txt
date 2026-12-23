=== Valuon Digital Receipts for WooCommerce ===
Contributors: ilyaognivets
Tags: woocommerce, digital receipts, warranty, e-receipt, pos
Requires at least: 6.2
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.1.2
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Automatically issue cryptographically signed (Ed25519) digital receipts and warranties for WooCommerce orders via Valuon.

== Description ==

**Valuon Digital Receipts for WooCommerce** connects your WooCommerce store to [Valuon](https://valuon.online) so every paid order automatically receives a tamper-proof, cryptographically signed (Ed25519) digital receipt and warranty record.

= Key Features =

* **Automatic Receipt Issuance:** Issues a signed digital receipt when an order reaches Processing or Completed status (with built-in idempotency to prevent duplicates).
* **Automatic Refund & Cancellation Sync:** Automatically updates the receipt in Valuon when an order is fully refunded, partially refunded (per line item), or cancelled in WooCommerce.
* **Built-in Customer Links:** Displays a verified digital receipt button on the WooCommerce Thank You page and inside standard WooCommerce customer order emails.
* **Warranty Tracking:** Applies a configurable default warranty period (0–120 months) to order items so customers receive automatic expiry reminders in Valuon.
* **HPOS Compatible:** Fully compatible with WooCommerce High-Performance Order Storage.

= External Services =

This plugin connects to the external [Valuon Merchant API](https://valuon.online/docs) (`https://valuon.online/api/v1/receipts`) to issue, refund, and void digital receipts for your WooCommerce orders.

When an order is paid, completed, refunded, or cancelled, the plugin sends the following order data to Valuon:
* Order ID, purchase date, line item names, quantities, prices, VAT rates, and configured default warranty period (recorded in your Valuon shop's configured currency).
* Customer billing email address and billing phone number (when provided) so the receipt can be linked to the buyer's Valuon account.

No data is transmitted until you enter a valid Shop API key in WooCommerce → Valuon Receipts.

* Service Website: https://valuon.online
* API Documentation: https://valuon.online/docs
* Terms of Use: https://valuon.online/terms
* Privacy Policy: https://valuon.online/privacy

== Installation ==

1. Upload and activate **Valuon Digital Receipts for WooCommerce** via **Plugins → Add New** in your WordPress dashboard.
2. Create a Shop API key (`vl_live_...`) in your [Valuon Business Panel](https://valuon.online/business) under **API & Integrations**.
3. Go to **WooCommerce → Valuon Receipts**, paste your Shop API key, set your default warranty period, and click **Save Changes**.

== Frequently Asked Questions ==

= Do I need a Valuon Business account? =
Yes. You can create a free Valuon account and register your shop at https://valuon.online/business to generate your Shop API key.

= Does it send extra emails to customers? =
No. Customers who already use Valuon receive free in-app and Telegram notifications, and the plugin optionally adds a receipt link directly inside WooCommerce's own order confirmation email and Thank You page.

= Is it compatible with WooCommerce HPOS? =
Yes, the plugin explicitly declares and supports WooCommerce High-Performance Order Storage (Custom Order Tables).

== Changelog ==

= 1.1.2 =
* Send stable refund event IDs and skip previously synchronized refunds.

= 1.1.1 =
* Match partial refunds by original order line and skip ambiguous refunds.

= 1.1.0 =
* Added Order Admin meta-box (HPOS & legacy compatible) showing receipt status, direct link, last error, and manual Issue / Retry button.
* Added "Test API Key" button in plugin settings to verify connectivity and display the connected Valuon shop name and currency.
* Added currency mismatch warning when WooCommerce store currency differs from the connected Valuon shop currency.
* Added per-product warranty override (`_valuon_warranty_months`) in Product Data → General.
* Improved partial refund line-item synchronization and email hook ordering so receipt links always appear in order confirmation emails.

= 1.0.0 =
* Initial release: automatic Ed25519 signed receipt issuance on Processing/Completed orders, refund/void sync, Thank You page button, and WooCommerce order email link.
