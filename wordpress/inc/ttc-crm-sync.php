<?php
/**
 * ThanksToChart: WordPress -> TTC CRM booking sync.
 *
 * Observes the EXISTING booking system in inc/booking.php (post type `ttc_booking`, meta `ttc_*`) and mirrors
 * every booking to the CRM in the background (WP-Cron, after the customer's request). It never changes booking,
 * payment, e-mail or availability behaviour. A CRM outage cannot affect a customer: failures are stored on the
 * booking (`_ttc_crm_sync`) and retried with back-off; the CRM de-duplicates by booking ID + event + version.
 *
 * Real lifecycle observed (booking.php):
 *  - ttc_b_create():   wp_insert_post + update_post_meta(ttc_program/date/time/name/email/phone/notes/amount/mrp/
 *                      status/paystate/token/created/expires/mode) [+ ttc_order for Razorpay]  -> queued on first ttc_status write
 *  - ttc_b_rest_verify(): after Razorpay signature check -> ttc_status=confirmed, ttc_payment, ttc_paystate=paid
 *  - admin edit (save_post_ttc_booking): ttc_status / ttc_paystate / ttc_expires changes
 *  - unpaid hold expiry: status stays 'pending' with ttc_expires in the past (slot is freed) -> synced as cancelled/expired
 *  - trash / permanent delete from the WordPress admin
 */
if (!defined('ABSPATH')) exit;

const TTC_CRM_PT = 'ttc_booking';
/** Meta keys whose change must reach the CRM. */
function ttc_crm_watch_keys() { return ['ttc_status', 'ttc_paystate', 'ttc_payment', 'ttc_order', 'ttc_date', 'ttc_time', 'ttc_expires', 'ttc_name', 'ttc_email', 'ttc_phone', 'ttc_notes']; }

function ttc_crm_key() { return defined('TTC_CRM_API_KEY') ? TTC_CRM_API_KEY : (string) get_option('ttc_crm_api_key', ''); }
function ttc_crm_base() { return rtrim(defined('TTC_CRM_BASE_URL') ? TTC_CRM_BASE_URL : (string) get_option('ttc_crm_base_url', ''), '/'); }
function ttc_crm_enabled() { return (bool) get_option('ttc_crm_enabled', 0) && ttc_crm_base() && ttc_crm_key(); }

/* ---------- change detection (never blocks, never throws into booking.php) ---------- */
function ttc_crm_queue($id) {
    try {
        $id = (int) $id;
        if (!$id || !ttc_crm_enabled() || get_post_type($id) !== TTC_CRM_PT) return;
        $prev = get_post_meta($id, '_ttc_crm_sync', true); $prev = is_array($prev) ? $prev : [];
        $ver = max(time(), (int) get_post_meta($id, '_ttc_crm_ver', true) + 1);   // monotonic per change; retries reuse it
        update_post_meta($id, '_ttc_crm_ver', $ver);
        update_post_meta($id, '_ttc_crm_sync', ['status' => 'queued', 'attempts' => 0, 'error' => '', 'at' => time()]);
        // Delay so booking.php finishes writing all of a booking's meta before we read it.
        if (!wp_next_scheduled('ttc_crm_sync_event', [$id])) wp_schedule_single_event(time() + 5, 'ttc_crm_sync_event', [$id]);
        // An unpaid hold expires silently (no write): schedule one more sync right after it lapses.
        $exp = (int) get_post_meta($id, ttc_expires, true);
        if ($exp > time()) wp_schedule_single_event($exp + 10, ttc_crm_sync_event, [$id]);
    } catch (Throwable $e) { error_log('[ttc-crm] queue failed: ' . $e->getMessage()); }
}
add_action('ttc_booking_changed', 'ttc_crm_queue', 10, 1);
foreach (['added_post_meta', 'updated_post_meta'] as $h) {
    add_action($h, function ($mid, $post_id, $key) {
        if (in_array($key, ttc_crm_watch_keys(), true)) ttc_crm_queue($post_id);
    }, 99, 3);
}
add_action('trashed_post', function ($id) { if (get_post_type($id) === TTC_CRM_PT) ttc_crm_queue($id); });
add_action('untrashed_post', function ($id) { if (get_post_type($id) === TTC_CRM_PT) ttc_crm_queue($id); });
// Permanent delete: tell the CRM it is cancelled. Skip bookings < 2 min old: booking.php deletes those itself
// when the Razorpay order cannot be created (the customer never got a booking).
add_action('before_delete_post', function ($id) {
    if (!ttc_crm_enabled() || get_post_type($id) !== TTC_CRM_PT) return;
    if (time() - (int) get_post_meta($id, 'ttc_created', true) < 120) return;
    $p = ttc_crm_build($id, true); if (!$p) return;
    $p['event'] = 'deleted'; $p['version'] = time();
    wp_schedule_single_event(time() + 5, 'ttc_crm_sync_event', [(int) $id, $p]);
});

/* ---------- payload from the real booking meta ---------- */
function ttc_crm_meta($id, $k) { return get_post_meta($id, 'ttc_' . $k, true); }
function ttc_crm_build($id, $force_cancel = false) {
    $p = get_post($id); if (!$p || $p->post_type !== TTC_CRM_PT) return null;
    $date = (string) ttc_crm_meta($id, 'date'); $time = (string) ttc_crm_meta($id, 'time');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !preg_match('/^\d{2}:\d{2}$/', $time)) return null;
    $dt = date_create_immutable($date . ' ' . $time, wp_timezone()); if (!$dt) return null;

    $pid = (int) ttc_crm_meta($id, 'program');
    $pr = function_exists('ttc_b_prog') ? ttc_b_prog($pid) : null;            // existing helper: duration, place, link, mode
    $status = (string) ttc_crm_meta($id, 'status') ?: 'pending';
    $paystate = (string) ttc_crm_meta($id, 'paystate') ?: 'pending';
    $exp = (int) ttc_crm_meta($id, 'expires');
    $expired = $status === 'pending' && $exp > 0 && time() > $exp;               // same rule ttc_b_active() uses to free the slot
    $cancelled = $force_cancel || $p->post_status === 'trash' || $status === 'cancelled' || $expired;
    $crm_status = $cancelled ? 'cancelled' : ($status === 'confirmed' ? 'confirmed' : 'pending');
    $pay = ['free' => 'free', 'venue' => 'venue', 'paid' => 'paid', 'pending' => 'pending'][$paystate] ?? 'unpaid';
    if ($expired && $pay === 'pending') $pay = 'unpaid';                           // never paid; hold lapsed
    $amount = (float) ttc_crm_meta($id, 'amount'); $mrp = (float) ttc_crm_meta($id, 'mrp');
    $order = (string) ttc_crm_meta($id, 'order'); $payment = (string) ttc_crm_meta($id, 'payment');
    $mode = $pay === 'free' ? 'free' : ($pay === 'venue' ? 'venue' : ($order !== '' ? 'razorpay' : 'manual'));
    $pmode = (string) ttc_crm_meta($id, 'mode');
    $sync = get_post_meta($id, '_ttc_crm_sync', true);

    $out = [
        'wp_booking_id' => (string) $id,
        'version' => (int) get_post_meta($id, '_ttc_crm_ver', true) ?: time(),
        'event' => get_post_meta($id, '_ttc_crm_done', true) ? 'updated' : 'created',
        'program_id' => (string) ($pid ?: $id),
        'program_title' => $pr ? $pr['title'] : ($pid ? get_the_title($pid) : 'Training'),
        'training_format' => $pmode ?: ($pr ? $pr['mode'] : ''),
        'duration_minutes' => $pr ? (int) $pr['duration'] : 60,
        'starts_at' => $dt->format(DATE_ATOM),
        'customer_name' => (string) ttc_crm_meta($id, 'name'), 'customer_email' => (string) ttc_crm_meta($id, 'email'),
        'customer_phone' => (string) ttc_crm_meta($id, 'phone'), 'notes' => (string) ttc_crm_meta($id, 'notes'),
        'amount' => $amount, 'mrp' => $mrp > 0 ? $mrp : null, 'currency' => 'INR',
        'status' => $crm_status, 'wp_status' => $expired ? 'expired' : ($p->post_status === 'trash' ? 'trashed' : $status),
        'payment_status' => $pay, 'payment_mode' => $mode, 'payment_ref' => $payment !== '' ? $payment : $order,
        'created_at' => ($c = (int) ttc_crm_meta($id, 'created')) ? gmdate('c', $c) : get_post_time('c', true, $id),
        'expires_at' => $exp > 0 ? gmdate('c', $exp) : null,
        'join_info' => $pr && $crm_status === 'confirmed' ? ($pr['mode'] !== 'offline' && $pr['link'] ? $pr['link'] : $pr['place']) : '',
        'journey' => 'website',
    ];
    $out = array_filter($out, function ($v) { return $v !== null && $v !== ''; });
    return apply_filters('ttc_crm_booking_payload', $out, $id);
}

/* ---------- delivery (WP-Cron; payload arg only for permanent deletes) ---------- */
add_action('ttc_crm_sync_event', function ($id, $fixed = null) {
    $id = (int) $id;
    $st = get_post_meta($id, '_ttc_crm_sync', true); $st = is_array($st) ? $st : [];
    $n = (int) ($st['attempts'] ?? 0) + 1;
    $fail = function ($msg, $retry = true) use ($id, $fixed, $n) {
        if (!$fixed) update_post_meta($id, '_ttc_crm_sync', ['status' => $retry && $n < 8 ? 'retrying' : 'failed', 'attempts' => $n, 'error' => substr($msg, 0, 200), 'at' => time()]);
        if ($retry && $n < 8) wp_schedule_single_event(time() + min(3600, 30 * pow(2, $n)), 'ttc_crm_sync_event', $fixed ? [$id, $fixed] : [$id]);
        error_log('[ttc-crm] sync #' . $id . ' attempt ' . $n . ': ' . substr($msg, 0, 200));   // never logs the key or customer data
    };
    if (!ttc_crm_enabled()) return;
    $payload = is_array($fixed) ? $fixed : ttc_crm_build($id);
    if (!$payload) return;                                    // booking removed (e.g. payment gateway failure) or incomplete: nothing to mirror
    $res = wp_remote_post(ttc_crm_base() . '/api/v1/wordpress/bookings', [
        'timeout' => 8, 'headers' => ['Authorization' => 'Bearer ' . ttc_crm_key(), 'Content-Type' => 'application/json'], 'body' => wp_json_encode($payload)]);
    if (is_wp_error($res)) return $fail($res->get_error_message());
    $code = (int) wp_remote_retrieve_response_code($res);
    if ($code >= 200 && $code < 300) {
        if (!$fixed) { update_post_meta($id, '_ttc_crm_done', 1); update_post_meta($id, '_ttc_crm_sync', ['status' => 'synced', 'attempts' => $n, 'error' => '', 'at' => time()]); }
        return;
    }
    $fail('CRM HTTP ' . $code, $code === 429 || $code >= 500);  // 4xx validation errors are not retried
}, 10, 2);

/* ---------- trusted CRM server bookings (WhatsApp journey) ----------
 * The WhatsApp journey books through the normal /ttc/v1/book route (single source of truth, same validation,
 * seats, e-mails). booking.php rate-limits that route to 8 bookings/hour per IP, and every WhatsApp customer
 * reaches WordPress from the CRM server's one IP. A request carrying the shared secret clears its own counter
 * before the callback runs. All other checks (slot, seats, duplicate email, honeypot) still apply. */
function ttc_crm_book_secret() { return defined('TTC_CRM_BOOK_SECRET') ? TTC_CRM_BOOK_SECRET : (string) get_option('ttc_crm_book_secret', ''); }
add_filter('rest_request_before_callbacks', function ($resp, $handler, $request) {
    if ($request->get_route() !== '/ttc/v1/book') return $resp;
    $k = (string) $request->get_header('x-ttc-server-key'); $sec = ttc_crm_book_secret();
    if ($sec !== '' && $k !== '' && hash_equals($sec, $k)) {
        $ip = isset($_SERVER['REMOTE_ADDR']) ? sanitize_text_field(wp_unslash($_SERVER['REMOTE_ADDR'])) : 'x';
        delete_transient('ttc_rl_' . md5($ip));
    }
    return $resp;
}, 10, 3);

/* ---------- admin: settings, list column, retry ---------- */
add_action('admin_init', function () {
    register_setting('ttc_crm_group', 'ttc_crm_enabled', ['sanitize_callback' => 'absint']);
    register_setting('ttc_crm_group', 'ttc_crm_base_url', ['sanitize_callback' => 'esc_url_raw']);
    register_setting('ttc_crm_group', 'ttc_crm_api_key', ['sanitize_callback' => 'sanitize_text_field']);
    register_setting('ttc_crm_group', 'ttc_crm_book_secret', ['sanitize_callback' => 'sanitize_text_field']);
});
add_filter('pre_update_option_ttc_crm_api_key', function ($new, $old) { return $new === '********' ? $old : $new; }, 10, 2);
add_filter('pre_update_option_ttc_crm_book_secret', function ($new, $old) { return $new === '********' ? $old : $new; }, 10, 2);
add_action('admin_menu', function () {
    add_submenu_page('edit.php?post_type=ttc_program', 'CRM Sync', 'CRM Sync', 'manage_options', 'ttc-crm-sync', function () {
        $failed = (new WP_Query(['post_type' => TTC_CRM_PT, 'post_status' => 'any', 'fields' => 'ids', 'posts_per_page' => 1, 'meta_query' => [['key' => '_ttc_crm_sync', 'value' => 'failed', 'compare' => 'LIKE']]]))->found_posts; ?>
        <div class="wrap"><h1>CRM sync</h1>
        <p>Bookings are mirrored to the TTC CRM in the background. Failed: <strong><?php echo (int) $failed; ?></strong>. Use "Retry CRM sync" on a booking row.</p>
        <form method="post" action="options.php"><?php settings_fields('ttc_crm_group'); ?><table class="form-table">
        <tr><th>Enable</th><td><label><input type="checkbox" name="ttc_crm_enabled" value="1" <?php checked(get_option('ttc_crm_enabled')); ?>> Send bookings to the CRM</label></td></tr>
        <tr><th>CRM base URL</th><td><input class="regular-text" type="url" name="ttc_crm_base_url" value="<?php echo esc_attr(get_option('ttc_crm_base_url')); ?>" placeholder="https://crm.example.com"><p class="description">Or define TTC_CRM_BASE_URL in wp-config.php.</p></td></tr>
        <tr><th>CRM API key</th><td><?php if (defined('TTC_CRM_API_KEY')) echo '<em>Set in wp-config.php</em>'; else { ?><input class="regular-text" type="password" autocomplete="off" name="ttc_crm_api_key" value="<?php echo esc_attr(get_option('ttc_crm_api_key') ? '********' : ''); ?>"><?php } ?><p class="description">Key with the "bookings:write" scope. Prefer define('TTC_CRM_API_KEY', '…') in wp-config.php. Never output to visitors.</p></td></tr>
        <tr><th>WhatsApp booking secret</th><td><?php if (defined('TTC_CRM_BOOK_SECRET')) echo '<em>Set in wp-config.php</em>'; else { ?><input class="regular-text" type="password" autocomplete="off" name="ttc_crm_book_secret" value="<?php echo esc_attr(get_option('ttc_crm_book_secret') ? '********' : ''); ?>"><?php } ?><p class="description">Long random string; use the same value as TTC_WP_BOOK_SECRET in the CRM. Lets the CRM's WhatsApp journey create bookings without the per-IP limit.</p></td></tr>
        </table><?php submit_button(); ?></form></div>
    <?php });
});
add_filter('manage_ttc_booking_posts_columns', function ($c) { $c['ttc_crm'] = 'CRM sync'; return $c; }, 20);
add_action('manage_ttc_booking_posts_custom_column', function ($col, $id) {
    if ($col !== 'ttc_crm') return;
    $s = get_post_meta($id, '_ttc_crm_sync', true); echo esc_html(is_array($s) ? $s['status'] . (!empty($s['error']) ? ' — ' . $s['error'] : '') : '—');
}, 10, 2);
add_filter('post_row_actions', function ($a, $post) {
    if ($post->post_type === TTC_CRM_PT && current_user_can('manage_options'))
        $a['ttc_crm'] = '<a href="' . esc_url(wp_nonce_url(admin_url('admin-post.php?action=ttc_crm_resync&post=' . $post->ID), 'ttc_crm_resync_' . $post->ID)) . '">Retry CRM sync</a>';
    return $a;
}, 10, 2);
add_action('admin_post_ttc_crm_resync', function () {
    $id = (int) ($_GET['post'] ?? 0);
    if (!current_user_can('manage_options') || !wp_verify_nonce($_GET['_wpnonce'] ?? '', 'ttc_crm_resync_' . $id)) wp_die('Not allowed', 403);
    ttc_crm_queue($id);   // new version => the CRM applies it; identical data creates no duplicates
    wp_safe_redirect(wp_get_referer() ?: admin_url('edit.php?post_type=ttc_booking')); exit;
});
