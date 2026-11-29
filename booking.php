<?php
/**
 * ThanksToChart training booking: programs (online/offline, free/paid), calendar + time-slot booking,
 * optional Razorpay payment, e-mail notifications, bookings list + CSV export.
 *
 * Dashboard:  Training Programs (add programs)  |  Training Programs > Bookings  |  Training Programs > Booking Settings
 * Front-end:  shortcode [ttc_booking]  (a "Book" page is created automatically)
 * Design:     assets/booking.css   Behaviour: assets/booking.js
 */
if (!defined('ABSPATH')) exit;

/* ================= post types ================= */
add_action('init', function () {
    register_post_type('ttc_program', [
        'labels' => ['name' => 'Training Programs', 'singular_name' => 'Training Program', 'add_new' => 'Add Program', 'add_new_item' => 'Add Training Program', 'edit_item' => 'Edit Training Program', 'menu_name' => 'Training Programs', 'all_items' => 'All Programs'],
        'public' => false, 'show_ui' => true, 'show_in_rest' => true, 'menu_icon' => 'dashicons-calendar-alt', 'menu_position' => 25,
        'supports' => ['title', 'editor', 'excerpt', 'thumbnail', 'page-attributes'],
    ]);
    register_post_type('ttc_booking', [
        'labels' => ['name' => 'Bookings', 'singular_name' => 'Booking', 'menu_name' => 'Bookings', 'all_items' => 'Bookings', 'edit_item' => 'Booking', 'search_items' => 'Search bookings'],
        'public' => false, 'show_ui' => true, 'show_in_menu' => 'edit.php?post_type=ttc_program',
        'supports' => ['title'], 'capability_type' => 'post', 'map_meta_cap' => true, 'capabilities' => ['create_posts' => 'do_not_allow'],
    ]);
});

/* ================= helpers ================= */
function ttc_b_opt($k, $d = '') {
    $o = get_option('ttc_book', []);
    return (is_array($o) && isset($o[$k]) && $o[$k] !== '') ? $o[$k] : $d;
}
function ttc_b_opt_raw($k, $d = '') {
    $o = get_option('ttc_book', []);
    return (is_array($o) && array_key_exists($k, $o)) ? $o[$k] : $d;
}
function ttc_b_clean_lines($str, $max = 12) {
    $out = [];
    foreach (preg_split('/\r\n|\r|\n/', (string) $str) as $l) {
        $l = trim(sanitize_text_field($l));
        if ($l !== '') $out[] = $l;
        if (count($out) >= $max) break;
    }
    return implode("\n", $out);
}
function ttc_b_lines_icons($str, $max = 12) {
    $out = [];
    foreach (preg_split('/\r\n|\r|\n/', (string) $str) as $l) {
        $l = trim($l);
        if ($l === '') continue;
        $i = '';
        if (preg_match('/^([\x{1F000}-\x{1FFFF}\x{2190}-\x{2BFF}\x{FE0F}\x{200D}]+)\s*(.*)$/u', $l, $m) && trim($m[2]) !== '') { $i = $m[1]; $l = trim($m[2]); }
        $out[] = ['i' => $i, 't' => $l];
        if (count($out) >= $max) break;
    }
    return $out;
}
function ttc_b_pct($mrp, $price) { return ($mrp > 0 && $price < $mrp) ? (int) round(($mrp - $price) / $mrp * 100) : 0; }
function ttc_b_times($str) {
    $out = [];
    foreach (preg_split('/[\s,;]+/', (string) $str) as $t) {
        if (preg_match('/^(\d{1,2}):(\d{2})$/', $t, $m) && (int) $m[1] < 24 && (int) $m[2] < 60) $out[] = sprintf('%02d:%02d', $m[1], $m[2]);
    }
    $out = array_values(array_unique($out)); sort($out);
    return $out;
}
function ttc_b_dates($str) {
    $out = [];
    foreach (preg_split('/[\s,;]+/', (string) $str) as $d) if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $d)) $out[] = $d;
    return array_values(array_unique($out));
}
function ttc_b_extra($str) {
    $out = [];
    foreach (preg_split('/\r\n|\r|\n/', (string) $str) as $l) {
        if (preg_match('/^\s*(\d{4}-\d{2}-\d{2})[ T]+(\d{1,2}):(\d{2})\s*$/', $l, $m)) $out[] = sprintf('%s %02d:%02d', $m[1], $m[2], $m[3]);
    }
    return array_values(array_unique($out));
}
function ttc_b_prog($p) {
    $p = get_post($p);
    if (!$p || $p->post_type !== 'ttc_program' || $p->post_status !== 'publish') return null;
    $m = function ($k, $d = '') use ($p) { $v = get_post_meta($p->ID, 'ttc_' . $k, true); return $v === '' ? $d : $v; };
    $days = get_post_meta($p->ID, 'ttc_days', true);
    $days = is_array($days) ? array_map('intval', $days) : [1, 2, 3, 4, 5];
    $mode = in_array($m('mode', 'online'), ['online', 'offline', 'hybrid'], true) ? $m('mode', 'online') : 'online';
    $price = max(0, (float) $m('price', 0));
    $mrp = max(0, (float) $m('mrp', 0));
    if ($mrp <= $price) $mrp = 0;
    $times = ttc_b_times($m('times', "10:00\n15:00"));
    $duration = max(10, (int) $m('duration', 60));
    $dstart = ''; $dend = '';
    $ta = ttc_b_times($m('day_start')); $tb = ttc_b_times($m('day_end'));
    if ($ta && $tb) {
        $x = explode(':', $ta[0]); $y = explode(':', $tb[0]);
        $mins = ((int) $y[0] * 60 + (int) $y[1]) - ((int) $x[0] * 60 + (int) $x[1]);
        if ($mins >= 10) { $times = [$ta[0]]; $duration = $mins; $dstart = $ta[0]; $dend = $tb[0]; }
    }
    $pm = (string) $m('pay_mode', '');
    if (!in_array($pm, ['online', 'venue', 'both'], true)) $pm = $mode === 'online' ? 'online' : 'both';
    if ($mode === 'online') $pm = 'online';
    return [
        'id' => $p->ID, 'slug' => $p->post_name, 'title' => get_the_title($p),
        'desc' => has_excerpt($p) ? wp_strip_all_tags(get_the_excerpt($p)) : wp_trim_words(wp_strip_all_tags($p->post_content), 28),
        'mode' => $mode, 'price' => $price, 'mrp' => $mrp, 'pct' => ttc_b_pct($mrp, $price),
        'duration' => $duration, 'seats' => max(1, (int) $m('seats', 10)),
        'days_count' => max(1, min(60, (int) $m('days_count', 1))), 'day_start' => $dstart, 'day_end' => $dend,
        'days' => $days, 'times' => $times,
        'window' => max(1, (int) $m('window', 60)), 'notice' => max(0, (int) $m('notice', 12)),
        'blocked' => ttc_b_dates($m('blocked')), 'extra' => ttc_b_extra($m('extra')),
        'place' => (string) $m('place'), 'link' => (string) $m('link'),
        'pay_mode' => $pm, 'pay_url' => (string) $m('pay_url'),
        'features' => ttc_b_lines_icons($m('features'), 12), 'notes' => ttc_b_lines_icons($m('notes'), 10),
        'img' => (string) get_the_post_thumbnail_url($p, 'medium_large'),
    ];
}
function ttc_b_public($pr) {
    $o = array_intersect_key($pr, array_flip(['id', 'slug', 'title', 'desc', 'mode', 'price', 'mrp', 'pct', 'duration', 'seats', 'window', 'place', 'img', 'days_count', 'day_start', 'day_end', 'pay_mode', 'features', 'notes']));
    $o['pay_link'] = $pr['pay_url'] !== '';
    return $o;
}
/* dates a multi-day program runs on, starting at $start (only the weekdays you enabled, skipping blocked dates) */
function ttc_b_course_dates($pr, $start) {
    $d = date_create_immutable($start . ' 00:00', wp_timezone());
    if (!$d) return [];
    $out = [$start];
    $guard = 0;
    while (count($out) < $pr['days_count'] && $guard < 400) {
        $d = $d->modify('+1 day'); $guard++;
        $ds = $d->format('Y-m-d');
        if (in_array((int) $d->format('w'), $pr['days'], true) && !in_array($ds, $pr['blocked'], true)) $out[] = $ds;
    }
    return count($out) === $pr['days_count'] ? $out : [];
}
function ttc_b_tokens($s) {
    $out = [];
    foreach (explode(',', strtolower((string) $s)) as $t) {
        $t = trim($t);
        if (in_array($t, ['free', 'paid', 'online', 'offline', 'hybrid'], true)) $out[] = $t;
    }
    return array_values(array_unique($out));
}
/* does a program match ALL of the filter words (free, paid, online, offline, hybrid)? */
function ttc_b_match($pr, $tokens) {
    foreach ($tokens as $t) {
        if ($t === 'free' && $pr['price'] > 0) return false;
        if ($t === 'paid' && $pr['price'] <= 0) return false;
        if ($t === 'online' && $pr['mode'] === 'offline') return false;
        if ($t === 'offline' && $pr['mode'] === 'online') return false;
        if ($t === 'hybrid' && $pr['mode'] !== 'hybrid') return false;
    }
    return true;
}
function ttc_b_book_url() {
    $u = trim((string) ttc_b_opt_raw('book_url', ''));
    if ($u !== '') return $u;
    $p = get_page_by_path('book');
    if ($p && $p->post_status === 'publish') return get_permalink($p);
    $f = get_posts(['post_type' => 'page', 'post_status' => 'publish', 's' => '[ttc_booking', 'numberposts' => 1]);
    if ($f) return get_permalink($f[0]);
    return home_url('/book/');
}
function ttc_b_link($query) {
    $u = ttc_b_book_url();
    return $u . (strpos($u, '?') === false ? '?' : '&') . $query;
}
function ttc_b_slots($pr, $date) {
    $tz = wp_timezone();
    $d = date_create_immutable($date . ' 00:00', $tz);
    if (!$d) return [];
    $today = new DateTimeImmutable('today', $tz);
    $now = new DateTimeImmutable('now', $tz);
    if ($d < $today || $d > $today->modify('+' . (int) $pr['window'] . ' days')) return [];
    if (in_array($date, $pr['blocked'], true)) return [];
    $times = in_array((int) $d->format('w'), $pr['days'], true) ? $pr['times'] : [];
    foreach ($pr['extra'] as $x) if (substr($x, 0, 10) === $date) $times[] = substr($x, 11, 5);
    $times = array_values(array_unique($times)); sort($times);
    $out = [];
    foreach ($times as $t) {
        $dt = date_create_immutable($date . ' ' . $t, $tz);
        if ($dt && $dt->getTimestamp() >= $now->getTimestamp() + $pr['notice'] * 3600) $out[] = $t;
    }
    return $out;
}
function ttc_b_active($pid, $from, $to) {
    $q = new WP_Query([
        'post_type' => 'ttc_booking', 'post_status' => 'publish', 'posts_per_page' => -1, 'fields' => 'ids', 'no_found_rows' => true,
        'meta_query' => [
            ['key' => 'ttc_program', 'value' => (string) $pid],
            ['key' => 'ttc_date', 'value' => [$from, $to], 'compare' => 'BETWEEN', 'type' => 'CHAR'],
            ['key' => 'ttc_status', 'value' => ['confirmed', 'pending'], 'compare' => 'IN'],
        ],
    ]);
    $ids = [];
    foreach ($q->posts as $id) {
        $exp = (int) get_post_meta($id, 'ttc_expires', true);
        if (get_post_meta($id, 'ttc_status', true) === 'pending' && $exp > 0 && time() > $exp) continue; // unpaid hold expired
        $ids[] = $id;
    }
    return $ids;
}
function ttc_b_when($date, $time) {
    $dt = date_create_immutable($date . ' ' . $time, wp_timezone());
    return $dt ? wp_date('l, j F Y, g:i A', $dt->getTimestamp()) : $date . ' ' . $time;
}

/* ================= REST ================= */
add_action('rest_api_init', function () {
    register_rest_route('ttc/v1', '/availability', ['methods' => 'GET', 'callback' => 'ttc_b_rest_avail', 'permission_callback' => '__return_true']);
    register_rest_route('ttc/v1', '/book', ['methods' => 'POST', 'callback' => 'ttc_b_rest_book', 'permission_callback' => '__return_true']);
    register_rest_route('ttc/v1', '/verify', ['methods' => 'POST', 'callback' => 'ttc_b_rest_verify', 'permission_callback' => '__return_true']);
});
function ttc_b_resp($data, $code = 200) {
    $r = new WP_REST_Response($data, $code);
    $r->header('Cache-Control', 'no-store');
    return $r;
}
function ttc_b_err($msg, $code = 400) { return ttc_b_resp(['ok' => false, 'message' => $msg], $code); }

function ttc_b_rest_avail(WP_REST_Request $r) {
    $pr = ttc_b_prog((int) $r->get_param('program'));
    $month = (string) $r->get_param('month');
    if (!$pr || !preg_match('/^\d{4}-\d{2}$/', $month)) return ttc_b_err('Invalid request.');
    $first = $month . '-01';
    $last = gmdate('Y-m-t', strtotime($first));
    $taken = [];
    foreach (ttc_b_active($pr['id'], $first, $last) as $id) {
        $k = get_post_meta($id, 'ttc_date', true) . '|' . get_post_meta($id, 'ttc_time', true);
        $taken[$k] = ($taken[$k] ?? 0) + 1;
    }
    $days = []; $courses = [];
    $n = (int) substr($last, 8, 2);
    for ($i = 1; $i <= $n; $i++) {
        $d = sprintf('%s-%02d', $month, $i);
        $slots = [];
        foreach (ttc_b_slots($pr, $d) as $t) $slots[] = ['t' => $t, 'left' => max(0, $pr['seats'] - ($taken[$d . '|' . $t] ?? 0))];
        if (!$slots) continue;
        if ($pr['days_count'] > 1) {
            $c = ttc_b_course_dates($pr, $d);
            if (!$c) continue;
            $courses[$d] = $c;
        }
        $days[$d] = $slots;
    }
    return ttc_b_resp(['ok' => true, 'days' => $days, 'courses' => (object) $courses]);
}

function ttc_b_rest_book(WP_REST_Request $r) {
    $p = $r->get_json_params();
    if (!is_array($p)) $p = $r->get_params();
    if (!empty($p['website'])) return ttc_b_err('Invalid request.');
    $ip = isset($_SERVER['REMOTE_ADDR']) ? sanitize_text_field(wp_unslash($_SERVER['REMOTE_ADDR'])) : 'x';
    $rk = 'ttc_rl_' . md5($ip);
    $cnt = (int) get_transient($rk);
    if ($cnt >= 8) return ttc_b_err('Too many attempts. Please try again in a while.', 429);
    set_transient($rk, $cnt + 1, HOUR_IN_SECONDS);

    $pr = ttc_b_prog((int) ($p['program'] ?? 0));
    if (!$pr) return ttc_b_err('Program not found.', 404);
    $date = sanitize_text_field($p['date'] ?? '');
    $time = sanitize_text_field($p['time'] ?? '');
    $name = sanitize_text_field($p['name'] ?? '');
    $email = sanitize_email($p['email'] ?? '');
    $phone = preg_replace('/[^\d+]/', '', (string) ($p['phone'] ?? ''));
    $notes = sanitize_textarea_field($p['notes'] ?? '');
    $digits = strlen(preg_replace('/\D/', '', $phone));
    if (strlen($name) < 2) return ttc_b_err('Please enter your name.');
    if (!is_email($email)) return ttc_b_err('Please enter a valid email address.');
    if ($digits < 7 || $digits > 15) return ttc_b_err('Please enter a valid phone / WhatsApp number.');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !in_array($time, ttc_b_slots($pr, $date), true)) return ttc_b_err('That slot is no longer available. Please pick another.', 409);

    $dates = ttc_b_course_dates($pr, $date);
    if (!$dates) return ttc_b_err('This program cannot be scheduled from that date. Please pick another date.', 409);
    $choice = (($p['payment'] ?? '') === 'venue') ? 'venue' : 'online';

    global $wpdb;
    $lock = 'ttc_book_' . $pr['id'];
    $wpdb->get_var($wpdb->prepare('SELECT GET_LOCK(%s, 5)', $lock));
    $res = ttc_b_create($pr, $date, $time, $name, $email, $phone, $notes, $choice, $dates);
    $wpdb->get_var($wpdb->prepare('SELECT RELEASE_LOCK(%s)', $lock));
    return $res;
}

function ttc_b_create($pr, $date, $time, $name, $email, $phone, $notes, $choice, $dates) {
    $taken = 0;
    foreach (ttc_b_active($pr['id'], $date, $date) as $id) {
        if (get_post_meta($id, 'ttc_time', true) !== $time) continue;
        $taken++;
        if (strtolower(get_post_meta($id, 'ttc_email', true)) === strtolower($email)) return ttc_b_err('You already have a booking for this slot.', 409);
    }
    if ($taken >= $pr['seats']) return ttc_b_err('Sorry, this slot has just been filled. Please pick another.', 409);

    $paid = $pr['price'] > 0;
    $rz = ttc_b_opt('rz_key') && ttc_b_opt('rz_secret');
    if (!$paid) $choice = 'free';
    elseif ($pr['pay_mode'] === 'venue') $choice = 'venue';
    elseif ($pr['pay_mode'] === 'online') $choice = 'online';
    elseif ($choice !== 'venue') $choice = 'online';
    $status = $choice === 'online' ? 'pending' : 'confirmed';
    $paystate = ['free' => 'free', 'venue' => 'venue', 'online' => 'pending'][$choice];
    $id = wp_insert_post(['post_type' => 'ttc_booking', 'post_status' => 'publish', 'post_title' => $name . ' - ' . $pr['title'] . ' - ' . $date . ' ' . $time], true);
    if (is_wp_error($id)) return ttc_b_err('Could not save your booking. Please try again.', 500);
    $token = wp_generate_password(24, false);
    $meta = ['program' => $pr['id'], 'date' => $date, 'time' => $time, 'dates' => implode(',', $dates), 'name' => $name, 'email' => $email, 'phone' => $phone, 'notes' => $notes,
        'amount' => $pr['price'], 'mrp' => $pr['mrp'], 'status' => $status, 'paystate' => $paystate, 'token' => $token, 'created' => time(),
        'expires' => ($choice === 'online' && $rz) ? time() + (int) ttc_b_opt('hold_min', 20) * 60 : 0, 'mode' => $pr['mode']];
    foreach ($meta as $k => $v) update_post_meta($id, 'ttc_' . $k, $v);

    $out = ['ok' => true, 'id' => $id, 'token' => $token, 'status' => $status, 'choice' => $choice, 'order' => null, 'manual' => false, 'link' => '', 'pay_url' => '',
        'summary' => ['program' => $pr['title'], 'date' => $date, 'time' => $time, 'dates' => $dates, 'when' => ttc_b_when($date, $time), 'mode' => $pr['mode'], 'duration' => $pr['duration'],
            'day_start' => $pr['day_start'], 'day_end' => $pr['day_end'], 'place' => $pr['place'], 'price' => $pr['price'], 'mrp' => $pr['mrp'], 'pct' => $pr['pct']]];
    if ($choice === 'online' && $rz) {
        $oid = ttc_b_rz_order((int) round($pr['price'] * 100), 'ttc_' . $id, ['booking' => (string) $id, 'program' => mb_substr($pr['title'], 0, 100)]);
        if (!$oid) { wp_delete_post($id, true); return ttc_b_err('Payment gateway is not reachable right now. Please try again shortly.', 502); }
        update_post_meta($id, 'ttc_order', $oid);
        $out['order'] = ['id' => $oid, 'amount' => (int) round($pr['price'] * 100), 'currency' => 'INR'];
        return ttc_b_resp($out);
    }
    if ($choice === 'online') { $out['manual'] = true; $out['pay_url'] = $pr['pay_url']; }
    if ($status === 'confirmed') $out['link'] = $pr['link'];
    ttc_b_mail_later($id, $status);
    return ttc_b_resp($out);
}

function ttc_b_rz_order($paise, $receipt, $notes) {
    $r = wp_remote_post('https://api.razorpay.com/v1/orders', [
        'timeout' => 20,
        'headers' => ['Authorization' => 'Basic ' . base64_encode(ttc_b_opt('rz_key') . ':' . ttc_b_opt('rz_secret')), 'Content-Type' => 'application/json'],
        'body' => wp_json_encode(['amount' => $paise, 'currency' => 'INR', 'receipt' => $receipt, 'notes' => $notes]),
    ]);
    if (is_wp_error($r) || (int) wp_remote_retrieve_response_code($r) !== 200) return null;
    $b = json_decode(wp_remote_retrieve_body($r), true);
    return (is_array($b) && !empty($b['id'])) ? $b['id'] : null;
}

function ttc_b_rest_verify(WP_REST_Request $r) {
    $p = $r->get_json_params();
    if (!is_array($p)) $p = $r->get_params();
    $id = (int) ($p['booking'] ?? 0);
    $post = $id ? get_post($id) : null;
    if (!$post || $post->post_type !== 'ttc_booking') return ttc_b_err('Booking not found.', 404);
    $m = function ($k) use ($id) { return (string) get_post_meta($id, 'ttc_' . $k, true); };
    if (!hash_equals($m('token'), (string) ($p['token'] ?? ''))) return ttc_b_err('Not allowed.', 403);
    $order = (string) ($p['razorpay_order_id'] ?? '');
    $pay = (string) ($p['razorpay_payment_id'] ?? '');
    $sig = (string) ($p['razorpay_signature'] ?? '');
    $expect = hash_hmac('sha256', $order . '|' . $pay, (string) ttc_b_opt('rz_secret'));
    if ($order === '' || $order !== $m('order') || !hash_equals($expect, $sig)) return ttc_b_err('Payment could not be verified. If money was deducted, please contact us with your payment ID.', 400);
    if ($m('status') !== 'confirmed') {
        update_post_meta($id, 'ttc_status', 'confirmed');
        update_post_meta($id, 'ttc_payment', $pay);
        update_post_meta($id, 'ttc_paystate', 'paid');
        ttc_b_mail_later($id, 'confirmed');
    }
    $pr = ttc_b_prog((int) $m('program'));
    return ttc_b_resp(['ok' => true, 'status' => 'confirmed', 'link' => $pr ? $pr['link'] : '']);
}

/* ================= e-mails ================= */
function ttc_b_mail($id, $type) {
    $m = function ($k) use ($id) { return (string) get_post_meta($id, 'ttc_' . $k, true); };
    $pid = (int) $m('program');
    $pr = ttc_b_prog($pid);
    $title = get_the_title($pid);
    $when = ttc_b_when($m('date'), $m('time'));
    $mode = ucfirst($m('mode'));
    $site = wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES);
    $amount = (float) $m('amount');
    $mrp = (float) $m('mrp');
    $pct = ttc_b_pct($mrp, $amount);
    $fee = $amount > 0 ? 'Rs ' . number_format($amount, 0) . ($pct > 0 ? ' (original Rs ' . number_format($mrp, 0) . ', ' . $pct . '% off)' : '') : 'Free';
    $lines = ['Program: ' . $title, 'When: ' . $when];
    $dl = array_values(array_filter(explode(',', $m('dates'))));
    if (count($dl) > 1) {
        $fd = function ($d) { $x = date_create_immutable($d . ' 00:00', wp_timezone()); return $x ? wp_date('D j M', $x->getTimestamp()) : $d; };
        $lines[] = 'Training days (' . count($dl) . '): ' . implode(', ', array_map($fd, $dl)) . ($pr && $pr['day_end'] !== '' ? ' | daily ' . $pr['day_start'] . ' to ' . $pr['day_end'] : '');
    }
    $lines[] = 'Mode: ' . $mode;
    $lines[] = 'Fee: ' . $fee;
    if ($m('paystate') === 'venue') $lines[] = 'Payment: to be paid at the venue';
    elseif ($m('paystate') === 'paid') $lines[] = 'Payment: received, thank you';
    if ($pr && $pr['place'] !== '' && $m('mode') !== 'online') $lines[] = 'Venue: ' . $pr['place'];
    if ($type === 'confirmed' && $pr && $pr['link'] !== '' && $m('mode') !== 'offline') $lines[] = 'Join link: ' . $pr['link'];
    $head = ['confirmed' => 'Your booking is confirmed.', 'pending' => 'We have received your booking request. It will be confirmed once payment is received.', 'cancelled' => 'Your booking has been cancelled.'][$type] ?? '';
    $sub = ['confirmed' => 'Booking confirmed: ', 'pending' => 'Booking request received: ', 'cancelled' => 'Booking cancelled: '][$type] ?? 'Booking: ';
    $body = 'Hi ' . $m('name') . ",\n\n" . $head . "\n\n" . implode("\n", $lines) . "\n\n";
    if ($type === 'pending') $body .= ttc_b_opt('manual_note', 'We will contact you shortly with payment details.') . "\n\n";
    $body .= 'Thanks,' . "\n" . $site;
    $admin = ttc_b_opt('admin_email', get_option('admin_email'));
    $h = ['Content-Type: text/plain; charset=UTF-8'];
    $hc = $admin ? array_merge($h, ['Reply-To: ' . $admin]) : $h;
    $ok = ttc_b_send($m('email'), $sub . $title, $body, $hc);
    if ($admin && $type !== 'cancelled') {
        $ha = is_email($m('email')) ? array_merge($h, ['Reply-To: ' . $m('name') . ' <' . $m('email') . '>']) : $h;
        $ok2 = ttc_b_send($admin, '[' . $site . '] ' . $sub . $title, "New booking (" . $type . ")\n\n" . 'Name: ' . $m('name') . "\nEmail: " . $m('email') . "\nPhone: " . $m('phone') . "\n" . implode("\n", $lines) . ($m('notes') !== '' ? "\nNotes: " . $m('notes') : ''), $ha);
        $ok = $ok && $ok2;
    }
    update_post_meta($id, 'ttc_mail', $ok ? 'sent ' . gmdate('Y-m-d H:i') . ' UTC' : 'FAILED ' . gmdate('Y-m-d H:i') . ' UTC: ' . (string) ($GLOBALS['ttc_mail_err'] ?? 'unknown error'));
    return $ok;
}
/* send after the visitor already got the response, so a slow mail server never delays booking */
function ttc_b_mail_later($id, $type) {
    add_action('shutdown', function () use ($id, $type) {
        if (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
        elseif (function_exists('litespeed_finish_request')) litespeed_finish_request();
        ttc_b_mail($id, $type);
    });
}
function ttc_b_send($to, $subject, $body, $headers = []) {
    $GLOBALS['ttc_mail_err'] = '';
    $ok = wp_mail($to, $subject, $body, $headers);
    $log = get_option('ttc_mail_log', []);
    if (!is_array($log)) $log = [];
    array_unshift($log, ['t' => time(), 'to' => (string) $to, 's' => (string) $subject, 'ok' => $ok ? 1 : 0, 'e' => $ok ? '' : (string) ($GLOBALS['ttc_mail_err'] ?: 'wp_mail returned false (server did not accept the message)')]);
    update_option('ttc_mail_log', array_slice($log, 0, 20), false);
    return $ok;
}
add_action('wp_mail_failed', function ($err) { $GLOBALS['ttc_mail_err'] = $err->get_error_message(); });
add_action('phpmailer_init', function ($m) {
    if (!ttc_b_opt('smtp_on')) return;
    $m->isSMTP();
    $m->Host = ttc_b_opt('smtp_host');
    $m->Port = (int) ttc_b_opt('smtp_port', 587);
    $enc = ttc_b_opt('smtp_enc', 'tls');
    $m->SMTPSecure = $enc === 'none' ? '' : $enc;
    $m->SMTPAutoTLS = $enc !== 'none';
    if (ttc_b_opt('smtp_user') !== '') { $m->SMTPAuth = true; $m->Username = ttc_b_opt('smtp_user'); $m->Password = ttc_b_opt('smtp_pass'); }
    $f = ttc_b_opt('from_email');
    if (is_email($f)) $m->Sender = $f;
});
add_filter('wp_mail_from', function ($e) { $f = ttc_b_opt('from_email'); return is_email($f) ? $f : $e; });
add_filter('wp_mail_from_name', function ($n) { $f = ttc_b_opt('from_name'); return $f !== '' ? $f : $n; });

/* ================= shortcode + assets ================= */
add_action('wp_enqueue_scripts', function () {
    $v = wp_get_theme()->get('Version');
    wp_register_style('ttc-booking', get_theme_file_uri('assets/booking.css'), [], $v);
    wp_register_script('ttc-booking', get_theme_file_uri('assets/booking.js'), [], $v, true);
});
function ttc_b_svg($n) {
    $d = [
        'check' => '<path d="M20 6 9 17l-5-5"/>',
        'shield' => '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
        'pin' => '<path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
        'phone' => '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z"/>',
        'mail' => '<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="m22 6-10 7L2 6"/>',
        'nav' => '<path d="m3 11 19-9-9 19-2-8-8-2Z"/>',
    ];
    return '<svg class="ttcb-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' . ($d[$n] ?? '') . '</svg>';
}
function ttc_b_li($row, $def) {
    $ic = $row['i'] !== '' ? '<span class="ttcb-emo">' . esc_html($row['i']) . '</span>' : ttc_b_svg($def);
    return $ic . '<span>' . esc_html($row['t']) . '</span>';
}
add_shortcode('ttc_booking', function ($atts) {
    $a = shortcode_atts(['program' => '', 'programs' => '', 'show' => '', 'pick' => ''], $atts);
    $progs = [];
    foreach (get_posts(['post_type' => 'ttc_program', 'post_status' => 'publish', 'numberposts' => -1, 'orderby' => ['menu_order' => 'ASC', 'title' => 'ASC']]) as $p) {
        $x = ttc_b_prog($p);
        if ($x) $progs[] = ttc_b_public($x);
    }
    wp_enqueue_style('ttc-booking');
    wp_enqueue_script('ttc-booking');
    $GLOBALS['ttc_booking_rendered'] = true;
    $get = function ($k) { return isset($_GET[$k]) ? sanitize_text_field(wp_unslash($_GET[$k])) : ''; };
    $one = $a['program'] !== '' ? $a['program'] : $get('program');
    $many = $a['programs'] !== '' ? $a['programs'] : $get('programs');
    $show = $a['show'] !== '' ? $a['show'] : $get('show');
    $pick = sanitize_title($a['pick'] !== '' ? $a['pick'] : $get('pick'));
    $focus = ''; $notice = ''; $empty_msg = '';
    $slugs = [];
    if ($one !== '') $slugs = [sanitize_title($one)];
    elseif ($many !== '') $slugs = array_values(array_filter(array_map('sanitize_title', explode(',', $many))));
    if ($slugs) {
        $f = [];
        foreach ($slugs as $sl) foreach ($progs as $x) if ($x['slug'] === $sl) { $f[] = $x; break; }
        if ($f) { $progs = $f; $focus = count($f) === 1 ? 'single' : 'list'; }
        else $notice = 'That link does not match a program, so all programs are shown.';
    } elseif ($show !== '') {
        $tk = ttc_b_tokens($show);
        if ($tk) {
            $progs = array_values(array_filter($progs, function ($x) use ($tk) { return ttc_b_match($x, $tk); }));
            $focus = 'list';
            if (!$progs) $empty_msg = 'No programs are available for this link right now.';
        }
    }
    $all_url = is_singular() ? get_permalink() : ttc_b_book_url();
    $cfg = [
        'rest' => esc_url_raw(rest_url('ttc/v1/')), 'programs' => $progs, 'pick' => $pick, 'focus' => $focus, 'all' => esc_url_raw($all_url), 'notice' => $notice, 'defFilter' => (string) ttc_b_opt('def_filter', 'free'),
        'pay' => (ttc_b_opt('rz_key') && ttc_b_opt('rz_secret')) ? 'razorpay' : 'manual', 'rzKey' => (string) ttc_b_opt('rz_key'),
        'site' => wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES), 'tz' => wp_timezone_string(),
        'manual' => ttc_b_opt('manual_note', 'We will contact you shortly with payment details to confirm your seat.'),
        'success' => ttc_b_opt('success_note', 'A confirmation email has been sent to you.'),
        'hold' => (int) ttc_b_opt('hold_min', 20), 'mapsBase' => 'https://www.google.com/maps/search/?api=1&query=',
        'empty' => $empty_msg !== '' ? $empty_msg : (current_user_can('edit_theme_options') ? 'No programs yet. Add one under Training Programs > Add Program in the dashboard.' : 'Training programs will be announced soon. Please check back.'),
    ];
    $light = ttc_b_opt('style', 'light') !== 'dark';
    $badge = (string) ttc_b_opt_raw('pg_badge', 'Online booking');
    $title = (string) ttc_b_opt_raw('pg_title', 'Book a training program');
    if ($focus === 'single' && $progs) $title = $progs[0]['title'];
    $sub = (string) ttc_b_opt_raw('pg_sub', 'Pick a program, choose your date and time, and confirm in a minute. Your confirmation arrives by email.');
    $pts = ttc_b_lines_icons(ttc_b_opt_raw('pg_points', "Confirmed by email\nSecure payment\nNo sign-up needed"));
    $addr = trim((string) ttc_b_opt_raw('addr', ''));
    $maps = trim((string) ttc_b_opt_raw('maps', '')) ?: 'https://www.google.com/maps/search/?api=1&query=' . rawurlencode($addr);
    $phone = trim((string) ttc_b_opt_raw('phone', ''));
    $cemail = trim((string) ttc_b_opt_raw('c_email', ''));
    $ntitle = (string) ttc_b_opt_raw('notes_title', 'Presenter notes');
    $notes = ttc_b_lines_icons(ttc_b_opt_raw('notes_global', ''), 10);
    $foot = ttc_b_lines_icons(ttc_b_opt_raw('foot', "Payments are processed securely by our payment partner.\nYour name, phone and email are used only for this booking and its receipt."), 6);
    $links = [];
    foreach (['terms_url' => 'Terms', 'refund_url' => 'Refunds & cancellation', 'privacy_url' => 'Privacy policy'] as $k => $l) {
        $u = trim((string) ttc_b_opt_raw($k, ''));
        if ($u !== '') $links[] = '<a href="' . esc_url($u) . '">' . esc_html($l) . '</a>';
    }
    ob_start(); ?>
<div class="ttcb <?php echo $light ? 'ttcb-light' : 'ttcb-dark'; ?>" data-ttcb>
  <header class="ttcb-head">
    <?php if ($badge !== '') : ?><span class="ttcb-badge"><i class="ttcb-dot"></i><?php echo esc_html($badge); ?></span><?php endif; ?>
    <h1 class="ttcb-h1"><?php echo esc_html($title); ?></h1>
    <?php if ($sub !== '') : ?><p class="ttcb-subhead"><?php echo esc_html($sub); ?></p><?php endif; ?>
    <?php if ($pts) : ?><ul class="ttcb-points"><?php foreach ($pts as $r) echo '<li>' . ttc_b_li($r, 'check') . '</li>'; ?></ul><?php endif; ?>
  </header>
  <div class="ttcb-layout">
    <div class="ttcb-main" data-ttcb-main></div>
    <aside class="ttcb-side">
      <section class="ttcb-card2" data-visit<?php echo $addr === '' ? ' hidden' : ''; ?>>
        <h4>Visit us</h4>
        <p class="ttcb-row"><?php echo ttc_b_svg('pin'); ?><span data-visit-addr><?php echo nl2br(esc_html($addr)); ?></span></p>
        <a class="ttcb-link" data-visit-map href="<?php echo esc_url($maps); ?>" target="_blank" rel="noopener"><?php echo ttc_b_svg('nav'); ?><span>Open in Google Maps</span></a>
      </section>
      <?php if ($phone !== '' || $cemail !== '') : ?>
      <section class="ttcb-card2">
        <h4>Questions?</h4>
        <?php if ($phone !== '') : ?><a class="ttcb-link" href="tel:<?php echo esc_attr(preg_replace('/[^\d+]/', '', $phone)); ?>"><?php echo ttc_b_svg('phone'); ?><span><?php echo esc_html($phone); ?></span></a><?php endif; ?>
        <?php if ($cemail !== '') : ?><a class="ttcb-link" href="mailto:<?php echo esc_attr($cemail); ?>"><?php echo ttc_b_svg('mail'); ?><span><?php echo esc_html($cemail); ?></span></a><?php endif; ?>
      </section>
      <?php endif; ?>
      <section class="ttcb-card2" data-notes<?php echo $notes ? '' : ' hidden'; ?>>
        <h4><?php echo esc_html($ntitle); ?></h4>
        <ul class="ttcb-notes" data-notes-list><?php foreach ($notes as $r) echo '<li class="ttcb-row">' . ttc_b_li($r, 'shield') . '</li>'; ?></ul>
      </section>
    </aside>
  </div>
  <?php if ($foot || $links) : ?><footer class="ttcb-foot"><?php foreach ($foot as $r) echo '<p>' . esc_html($r['t']) . '</p>'; if ($links) echo '<p>' . implode(' &middot; ', $links) . '</p>'; ?></footer><?php endif; ?>
</div>
<script type="application/json" class="ttcb-cfg"><?php echo wp_json_encode($cfg, JSON_HEX_TAG | JSON_HEX_AMP); ?></script>
<?php
    return ob_get_clean();
});
add_filter('body_class', function ($c) {
    if (!empty($GLOBALS['ttc_booking_rendered'])) $c[] = 'ttc-has-booking';
    return $c;
});

/* create the Book page once */
add_action('admin_init', function () {
    if (get_option('ttc_book_page') || !current_user_can('manage_options')) return;
    $exists = get_page_by_path('book');
    if (!$exists) {
        wp_insert_post(['post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Book a Training', 'post_name' => 'book', 'post_content' => "<!-- wp:shortcode -->\n[ttc_booking]\n<!-- /wp:shortcode -->"]);
    }
    update_option('ttc_book_page', 1);
});

/* ================= admin: program fields ================= */
add_action('add_meta_boxes', function () {
    add_meta_box('ttc_prog', 'Booking details', 'ttc_b_prog_box', 'ttc_program', 'normal', 'high');
    add_meta_box('ttc_bk', 'Booking', 'ttc_b_booking_box', 'ttc_booking', 'normal', 'high');
});
function ttc_b_prog_box($post) {
    wp_nonce_field('ttc_prog_save', 'ttc_prog_nonce');
    $g = function ($k, $d = '') use ($post) { $v = get_post_meta($post->ID, 'ttc_' . $k, true); return $v === '' ? $d : $v; };
    $days = get_post_meta($post->ID, 'ttc_days', true);
    if (!is_array($days)) $days = [1, 2, 3, 4, 5];
    $names = [1 => 'Mon', 2 => 'Tue', 3 => 'Wed', 4 => 'Thu', 5 => 'Fri', 6 => 'Sat', 0 => 'Sun'];
    $mrp = (float) $g('mrp', 0); $price = (float) $g('price', 0);
    $pct = ($mrp > 0 && $price < $mrp) ? round(($mrp - $price) / $mrp * 100) : '';
    $mode = $g('mode', 'online'); $pm = $g('pay_mode', $mode === 'online' ? 'online' : 'both'); ?>
<style>.ttc-pf{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px 20px}.ttc-pf label{display:block;font-weight:600;margin-top:10px}.ttc-pf input[type=text],.ttc-pf input[type=number],.ttc-pf input[type=time],.ttc-pf input[type=url],.ttc-pf select,.ttc-pf textarea{width:100%}.ttc-pf em{font-weight:400;color:#646970}.ttc-wide{grid-column:1/-1}.ttc-pf h3{grid-column:1/-1;margin:18px 0 0;padding-top:12px;border-top:1px solid #dcdcde}#ttc_calc{grid-column:1/-1;color:#1a7f37;font-weight:600;margin:2px 0 0}</style>
<div class="ttc-pf">
  <label>Mode<select name="ttc_mode"><?php foreach (['online' => 'Online', 'offline' => 'Offline (in person)', 'hybrid' => 'Hybrid (online + offline)'] as $k => $l) echo '<option value="' . $k . '"' . selected($mode, $k, false) . '>' . esc_html($l) . '</option>'; ?></select></label>

  <h3>Pricing</h3>
  <label>Original price in &#8377; <em>(shown with a cross mark)</em><input type="number" min="0" step="1" id="ttc_mrp" name="ttc_mrp" value="<?php echo $mrp > 0 ? esc_attr($mrp) : ''; ?>" placeholder="e.g. 5999"></label>
  <label>Discount % <em>(auto-calculated)</em><input type="number" min="0" max="100" step="1" id="ttc_pct" name="ttc_pct" value="<?php echo esc_attr($pct); ?>" placeholder="e.g. 61"></label>
  <label>Selling price in &#8377; <em>(what the student pays; 0 = Free)</em><input type="number" min="0" step="1" id="ttc_price" name="ttc_price" value="<?php echo esc_attr($price); ?>" placeholder="e.g. 2345"></label>
  <div id="ttc_calc"></div>
  <p class="description ttc-wide">Example: Original 5999, Discount 61%, Selling price 2345. Type the Original price and either the Discount % or the Selling price; the other one fills in automatically. Leave Original price empty for no discount.</p>

  <h3>Schedule</h3>
  <label>Number of days <em>(1 = single session)</em><input type="number" min="1" max="60" name="ttc_days_count" value="<?php echo esc_attr($g('days_count', 1)); ?>"></label>
  <label>Daily timing: from <em>(e.g. 10:00)</em><input type="time" name="ttc_day_start" value="<?php echo esc_attr($g('day_start')); ?>"></label>
  <label>Daily timing: to <em>(e.g. 17:00)</em><input type="time" name="ttc_day_end" value="<?php echo esc_attr($g('day_end')); ?>"></label>
  <label>Seats per batch / slot<input type="number" min="1" name="ttc_seats" value="<?php echo esc_attr($g('seats', 10)); ?>"></label>
  <p class="description ttc-wide">With several days, students choose the <strong>start date</strong> and the program runs on the following available weekdays (below) for the number of days you set, every day at the daily timing. If the daily timing is filled, it replaces the time slots and session length below.</p>
  <div class="ttc-wide"><label>Available weekdays</label>
    <?php foreach ($names as $n => $l) echo '<label style="display:inline-block;margin-right:14px;font-weight:400"><input type="checkbox" name="ttc_days[]" value="' . $n . '"' . checked(in_array($n, array_map('intval', $days), true), true, false) . '> ' . $l . '</label>'; ?></div>
  <label>Time slots <em>(24-hour, one per line; used when daily timing is empty)</em><textarea rows="4" name="ttc_times"><?php echo esc_textarea($g('times', "10:00\n15:00")); ?></textarea></label>
  <label>Session length (minutes) <em>(used when daily timing is empty)</em><input type="number" min="10" step="5" name="ttc_duration" value="<?php echo esc_attr($g('duration', 60)); ?>"></label>
  <label>Extra one-off start dates <em>(one per line: 2026-12-05 11:00)</em><textarea rows="4" name="ttc_extra"><?php echo esc_textarea($g('extra')); ?></textarea></label>
  <label>Blocked dates <em>(holidays, one per line: 2026-12-25)</em><textarea rows="3" name="ttc_blocked"><?php echo esc_textarea($g('blocked')); ?></textarea></label>
  <div>
    <label>Bookable up to (days ahead)<input type="number" min="1" max="365" name="ttc_window" value="<?php echo esc_attr($g('window', 60)); ?>"></label>
    <label>Minimum notice (hours)<input type="number" min="0" max="720" name="ttc_notice" value="<?php echo esc_attr($g('notice', 12)); ?>"></label>
  </div>

  <h3>Payment (when the selling price is above 0)</h3>
  <label>Payment options<select name="ttc_pay_mode">
    <option value="online" <?php selected($pm, 'online'); ?>>Pay online now (payment button)</option>
    <option value="both" <?php selected($pm, 'both'); ?>>Student chooses: pay online now OR pay at venue</option>
    <option value="venue" <?php selected($pm, 'venue'); ?>>Pay at venue only (seat reserved, no online payment)</option></select>
    <span class="description">Online programs always use online payment.</span></label>
  <label>Payment link <em>(optional: Razorpay Payment Link / page / UPI link, used for the Pay button when Razorpay keys are not entered)</em><input type="url" name="ttc_pay_url" value="<?php echo esc_attr($g('pay_url')); ?>" placeholder="https://rzp.io/..."></label>

  <h3>Venue and link</h3>
  <label>Venue / address <em>(offline or hybrid; shown under &ldquo;Visit us&rdquo; when this program is selected)</em><input type="text" name="ttc_place" value="<?php echo esc_attr($g('place')); ?>"></label>
  <label>Meeting link <em>(Zoom / Google Meet; only sent to confirmed students)</em><input type="url" name="ttc_link" value="<?php echo esc_attr($g('link')); ?>"></label>

  <h3>Program highlights and notes</h3>
  <label>Feature chips <em>(one per line; start a line with an emoji to change its icon, e.g. &#128202; Live chart practice)</em><textarea rows="5" name="ttc_features"><?php echo esc_textarea($g('features')); ?></textarea></label>
  <label>Presenter notes <em>(one per line; shown in the notes card when this program is selected. Leave empty to use the page-wide notes)</em><textarea rows="5" name="ttc_notes"><?php echo esc_textarea($g('notes')); ?></textarea></label>
</div>
<p class="description" style="margin-top:14px">The short summary on the booking page is taken from the Excerpt box (or the first lines of the description). Times use the site time zone (Settings &rarr; General).</p>
<script>(function(){var m=document.getElementById('ttc_mrp'),d=document.getElementById('ttc_pct'),p=document.getElementById('ttc_price'),o=document.getElementById('ttc_calc');if(!m)return;function n(e){return parseFloat(e.value)}function show(){var a=n(m),b=n(p);o.textContent=(a>0&&b>=0&&b<a)?'Students will see: Rs '+a+' crossed out, '+Math.round((a-b)/a*100)+'% off, now Rs '+b:''}function fromPct(){var a=n(m),c=n(d);if(a>0&&c>=0&&c<=100)p.value=Math.round(a*(100-c)/100);show()}function fromPrice(){var a=n(m),b=n(p);d.value=(a>0&&b>=0&&b<a)?Math.round((a-b)/a*100):'';show()}d.addEventListener('input',fromPct);p.addEventListener('input',fromPrice);m.addEventListener('input',fromPrice);show()})();</script>
<?php }
add_action('save_post_ttc_program', function ($id) {
    if (!isset($_POST['ttc_prog_nonce']) || !wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['ttc_prog_nonce'])), 'ttc_prog_save')) return;
    if ((defined('DOING_AUTOSAVE') && DOING_AUTOSAVE) || !current_user_can('edit_post', $id)) return;
    $in = function ($k) { return isset($_POST[$k]) ? wp_unslash($_POST[$k]) : ''; };
    $mode = in_array($in('ttc_mode'), ['online', 'offline', 'hybrid'], true) ? $in('ttc_mode') : 'online';
    $days = array_values(array_filter(array_map('intval', (array) $in('ttc_days')), function ($d) { return $d >= 0 && $d <= 6; }));
    $days = isset($_POST['ttc_days']) ? $days : [];
    $mrp = max(0, (float) $in('ttc_mrp'));
    $pct = (float) $in('ttc_pct');
    $raw = trim((string) $in('ttc_price'));
    $price = $raw !== '' ? max(0, (float) $raw) : (($mrp > 0 && $pct > 0 && $pct <= 100) ? round($mrp * (100 - $pct) / 100) : 0);
    if ($mrp <= $price) $mrp = 0;
    $pm = in_array($in('ttc_pay_mode'), ['online', 'venue', 'both'], true) ? $in('ttc_pay_mode') : 'online';
    $t = ttc_b_times($in('ttc_day_start')); $t2 = ttc_b_times($in('ttc_day_end'));
    $vals = [
        'mode' => $mode, 'price' => $price, 'mrp' => $mrp, 'duration' => max(10, (int) $in('ttc_duration')), 'seats' => max(1, (int) $in('ttc_seats')),
        'days_count' => max(1, min(60, (int) $in('ttc_days_count'))), 'day_start' => $t ? $t[0] : '', 'day_end' => $t2 ? $t2[0] : '',
        'days' => $days, 'times' => implode("\n", ttc_b_times($in('ttc_times'))), 'extra' => implode("\n", ttc_b_extra($in('ttc_extra'))),
        'blocked' => implode("\n", ttc_b_dates($in('ttc_blocked'))), 'window' => max(1, min(365, (int) $in('ttc_window'))), 'notice' => max(0, min(720, (int) $in('ttc_notice'))),
        'pay_mode' => $pm, 'pay_url' => esc_url_raw($in('ttc_pay_url')),
        'place' => sanitize_text_field($in('ttc_place')), 'link' => esc_url_raw($in('ttc_link')),
        'features' => ttc_b_clean_lines($in('ttc_features'), 12), 'notes' => ttc_b_clean_lines($in('ttc_notes'), 10),
    ];
    foreach ($vals as $k => $v) update_post_meta($id, 'ttc_' . $k, $v);
});
add_filter('manage_ttc_program_posts_columns', function ($c) {
    return ['cb' => $c['cb'], 'title' => 'Program', 'ttc_mode' => 'Mode', 'ttc_price' => 'Fee', 'ttc_days' => 'Days / timing', 'ttc_seats' => 'Seats / slot', 'date' => $c['date']];
});
add_action('manage_ttc_program_posts_custom_column', function ($col, $id) {
    $v = function ($k, $d = '') use ($id) { $x = get_post_meta($id, 'ttc_' . $k, true); return $x === '' ? $d : $x; };
    if ($col === 'ttc_mode') echo esc_html(ucfirst($v('mode', 'online')));
    if ($col === 'ttc_price') {
        $pr = (float) $v('price', 0); $mr = (float) $v('mrp', 0);
        if ($pr <= 0) echo 'Free';
        else echo ($mr > $pr ? '<s>&#8377;' . esc_html(number_format($mr, 0)) . '</s> ' : '') . '&#8377;' . esc_html(number_format($pr, 0)) . ($mr > $pr ? ' (' . ttc_b_pct($mr, $pr) . '% off)' : '');
    }
    if ($col === 'ttc_days') {
        $n = (int) $v('days_count', 1);
        echo $n . ($n > 1 ? ' days' : ' day') . ($v('day_start') && $v('day_end') ? ', ' . esc_html($v('day_start') . ' - ' . $v('day_end')) : ', ' . (int) $v('duration', 60) . ' min');
    }
    if ($col === 'ttc_seats') echo (int) $v('seats', 10);
}, 10, 2);

/* ================= admin: bookings ================= */
function ttc_b_booking_box($post) {
    wp_nonce_field('ttc_bk_save', 'ttc_bk_nonce');
    $m = function ($k) use ($post) { return (string) get_post_meta($post->ID, 'ttc_' . $k, true); };
    $st = $m('status') ?: 'pending';
    $rows = ['Program' => get_the_title((int) $m('program')), 'When' => ttc_b_when($m('date'), $m('time')), 'Training days' => (strpos($m('dates'), ',') !== false ? str_replace(',', ', ', $m('dates')) : ''), 'Name' => $m('name'), 'Email' => $m('email'), 'Phone / WhatsApp' => $m('phone'),
        'Fee' => (float) $m('amount') > 0 ? 'Rs ' . number_format((float) $m('amount'), 0) : 'Free', 'Razorpay order' => $m('order'), 'Razorpay payment' => $m('payment'), 'Notes' => $m('notes')];
    echo '<table class="form-table"><tbody>';
    foreach ($rows as $l => $v) if ($v !== '') echo '<tr><th>' . esc_html($l) . '</th><td>' . esc_html($v) . '</td></tr>';
    echo '<tr><th><label for="ttc_status">Status</label></th><td><select id="ttc_status" name="ttc_status">';
    foreach (['pending' => 'Pending (awaiting payment)', 'confirmed' => 'Confirmed', 'cancelled' => 'Cancelled'] as $k => $l) echo '<option value="' . $k . '"' . selected($st, $k, false) . '>' . esc_html($l) . '</option>';
    echo '</select><p class="description">Changing to Confirmed or Cancelled e-mails the student automatically.</p></td></tr>';
    $ps = $m('paystate') ?: 'pending';
    echo '<tr><th><label for="ttc_paystate">Payment</label></th><td><select id="ttc_paystate" name="ttc_paystate">';
    foreach (['free' => 'Free program', 'pending' => 'Awaiting payment', 'venue' => 'Pay at venue (due)', 'paid' => 'Paid'] as $k => $l) echo '<option value="' . $k . '"' . selected($ps, $k, false) . '>' . esc_html($l) . '</option>';
    echo '</select></td></tr>';
    echo '<tr><th>Email status</th><td>' . esc_html($m('mail') ?: 'not sent yet') . '<br><a class="button" style="margin-top:6px" href="' . esc_url(wp_nonce_url(admin_url('admin-post.php?action=ttc_resend&id=' . $post->ID), 'ttc_resend_' . $post->ID)) . '">Resend email now</a>';
    if (isset($_GET['ttc_resent'])) echo ' <strong>' . ($_GET['ttc_resent'] === '1' ? 'Sent.' : 'Failed: ' . esc_html((string) ($GLOBALS['ttc_mail_err'] ?? 'see Booking Settings > recent emails'))) . '</strong>';
    echo '</td></tr></tbody></table>';
}
add_action('save_post_ttc_booking', function ($id) {
    if (!isset($_POST['ttc_bk_nonce']) || !wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['ttc_bk_nonce'])), 'ttc_bk_save')) return;
    if ((defined('DOING_AUTOSAVE') && DOING_AUTOSAVE) || !current_user_can('edit_post', $id)) return;
    if (isset($_POST['ttc_paystate']) && in_array($_POST['ttc_paystate'], ['free', 'pending', 'venue', 'paid'], true)) update_post_meta($id, 'ttc_paystate', sanitize_key(wp_unslash($_POST['ttc_paystate'])));
    $new = isset($_POST['ttc_status']) ? sanitize_key(wp_unslash($_POST['ttc_status'])) : '';
    if (!in_array($new, ['pending', 'confirmed', 'cancelled'], true)) return;
    $old = (string) get_post_meta($id, 'ttc_status', true);
    if ($new === $old) return;
    update_post_meta($id, 'ttc_status', $new);
    if ($new !== 'pending') update_post_meta($id, 'ttc_expires', 0);
    if ($new === 'confirmed' || $new === 'cancelled') ttc_b_mail($id, $new);
});
add_filter('manage_ttc_booking_posts_columns', function ($c) {
    return ['cb' => $c['cb'], 'title' => 'Booking', 'ttc_prog' => 'Program', 'ttc_when' => 'Session', 'ttc_cust' => 'Student', 'ttc_amt' => 'Fee', 'ttc_st' => 'Status', 'date' => 'Booked on'];
});
add_action('manage_ttc_booking_posts_custom_column', function ($col, $id) {
    $m = function ($k) use ($id) { return (string) get_post_meta($id, 'ttc_' . $k, true); };
    if ($col === 'ttc_prog') echo esc_html(get_the_title((int) $m('program')));
    if ($col === 'ttc_when') echo esc_html(ttc_b_when($m('date'), $m('time')));
    if ($col === 'ttc_cust') echo esc_html($m('name')) . '<br>' . esc_html($m('email')) . '<br>' . esc_html($m('phone'));
    if ($col === 'ttc_amt') echo ((float) $m('amount') > 0 ? '&#8377;' . esc_html(number_format((float) $m('amount'), 0)) : 'Free') . ($m('paystate') ? '<br><small>' . esc_html(['free' => '', 'pending' => 'Awaiting payment', 'venue' => 'Pay at venue', 'paid' => 'Paid'][$m('paystate')] ?? '') . '</small>' : '');
    if ($col === 'ttc_st') echo esc_html(ucfirst($m('status')));
}, 10, 2);
add_action('manage_posts_extra_tablenav', function ($which) {
    global $typenow;
    if ($which === 'top' && $typenow === 'ttc_booking' && current_user_can('manage_options')) {
        echo '<a class="button" href="' . esc_url(wp_nonce_url(admin_url('admin-post.php?action=ttc_export'), 'ttc_export')) . '">Export CSV</a>';
    }
});
add_action('admin_post_ttc_export', function () {
    if (!current_user_can('manage_options')) wp_die('No access');
    check_admin_referer('ttc_export');
    $safe = function ($v) { $v = (string) $v; return ($v !== '' && strpos('=+-@', $v[0]) !== false) ? "'" . $v : $v; };
    nocache_headers();
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename=ttc-bookings-' . gmdate('Y-m-d') . '.csv');
    $o = fopen('php://output', 'w');
    fputcsv($o, ['ID', 'Booked on', 'Program', 'Session date', 'Session time', 'Name', 'Email', 'Phone', 'Fee (INR)', 'Status', 'Razorpay payment', 'Notes']);
    foreach (get_posts(['post_type' => 'ttc_booking', 'post_status' => 'publish', 'numberposts' => -1, 'orderby' => 'date', 'order' => 'DESC']) as $b) {
        $m = function ($k) use ($b) { return (string) get_post_meta($b->ID, 'ttc_' . $k, true); };
        fputcsv($o, [$b->ID, $b->post_date, $safe(get_the_title((int) $m('program'))), $m('date'), $m('time'), $safe($m('name')), $safe($m('email')), $safe($m('phone')), $m('amount'), $m('status'), $m('payment'), $safe($m('notes'))]);
    }
    fclose($o);
    exit;
});

/* ================= admin: settings ================= */
add_action('admin_post_ttc_resend', function () {
    $id = (int) ($_GET['id'] ?? 0);
    check_admin_referer('ttc_resend_' . $id);
    if (!$id || !current_user_can('edit_post', $id)) wp_die('No access');
    $st = get_post_meta($id, 'ttc_status', true);
    $ok = ttc_b_mail($id, in_array($st, ['confirmed', 'cancelled'], true) ? $st : 'pending');
    wp_safe_redirect(add_query_arg('ttc_resent', $ok ? '1' : '0', get_edit_post_link($id, 'raw')));
    exit;
});
add_action('admin_post_ttc_test_mail', function () {
    if (!current_user_can('manage_options')) wp_die('No access');
    check_admin_referer('ttc_test_mail');
    $to = ttc_b_opt('admin_email', get_option('admin_email'));
    $ok = ttc_b_send($to, 'Test email from ' . wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES), "If you can read this, booking emails can be sent from your website.\n\nSent: " . wp_date('j M Y, g:i A'), ['Content-Type: text/plain; charset=UTF-8']);
    wp_safe_redirect(add_query_arg(['page' => 'ttc-book-settings', 'post_type' => 'ttc_program', 'ttc_test' => $ok ? '1' : '0'], admin_url('edit.php')));
    exit;
});
add_action('admin_init', function () {
    register_setting('ttc_book_group', 'ttc_book', ['sanitize_callback' => function ($in) {
        $old = get_option('ttc_book', []);
        $old = is_array($old) ? $old : [];
        $in = is_array($in) ? $in : [];
        $keep = function ($k, $new) use ($old) { return $new !== '' ? $new : ($old[$k] ?? ''); };
        $enc = in_array($in['smtp_enc'] ?? '', ['tls', 'ssl', 'none'], true) ? $in['smtp_enc'] : 'tls';
        return [
            'admin_email' => sanitize_email($in['admin_email'] ?? ''),
            'hold_min' => max(5, min(120, (int) ($in['hold_min'] ?? 20))),
            'rz_key' => sanitize_text_field($in['rz_key'] ?? ''),
            'rz_secret' => $keep('rz_secret', trim(sanitize_text_field($in['rz_secret'] ?? ''))),
            'manual_note' => sanitize_textarea_field($in['manual_note'] ?? ''),
            'success_note' => sanitize_textarea_field($in['success_note'] ?? ''),
            'smtp_on' => empty($in['smtp_on']) ? 0 : 1,
            'smtp_host' => sanitize_text_field($in['smtp_host'] ?? ''),
            'smtp_port' => max(1, min(65535, (int) ($in['smtp_port'] ?? 587))),
            'smtp_enc' => $enc,
            'smtp_user' => sanitize_text_field($in['smtp_user'] ?? ''),
            'smtp_pass' => $keep('smtp_pass', trim((string) ($in['smtp_pass'] ?? ''))),
            'from_email' => sanitize_email($in['from_email'] ?? ''),
            'from_name' => sanitize_text_field($in['from_name'] ?? ''),
            'pg_badge' => sanitize_text_field($in['pg_badge'] ?? ''), 'pg_title' => sanitize_text_field($in['pg_title'] ?? ''), 'pg_sub' => sanitize_textarea_field($in['pg_sub'] ?? ''),
            'pg_points' => ttc_b_clean_lines($in['pg_points'] ?? '', 8), 'addr' => sanitize_textarea_field($in['addr'] ?? ''), 'maps' => esc_url_raw($in['maps'] ?? ''),
            'phone' => sanitize_text_field($in['phone'] ?? ''), 'c_email' => sanitize_email($in['c_email'] ?? ''),
            'notes_title' => sanitize_text_field($in['notes_title'] ?? ''), 'notes_global' => ttc_b_clean_lines($in['notes_global'] ?? '', 10), 'foot' => ttc_b_clean_lines($in['foot'] ?? '', 6),
            'terms_url' => esc_url_raw($in['terms_url'] ?? ''), 'refund_url' => esc_url_raw($in['refund_url'] ?? ''), 'privacy_url' => esc_url_raw($in['privacy_url'] ?? ''),
            'style' => (($in['style'] ?? '') === 'dark') ? 'dark' : 'light',
            'book_url' => esc_url_raw($in['book_url'] ?? ''),
            'def_filter' => in_array($in['def_filter'] ?? '', ['all', 'free', 'paid', 'online', 'offline'], true) ? $in['def_filter'] : 'free',
        ];
    }]);
});
add_action('admin_menu', function () {
    add_submenu_page('edit.php?post_type=ttc_program', 'Booking Settings', 'Booking Settings', 'manage_options', 'ttc-book-settings', function () {
        $has = ttc_b_opt('rz_secret') !== '';
        $hasp = ttc_b_opt('smtp_pass') !== '';
        $log = get_option('ttc_mail_log', []); $log = is_array($log) ? $log : [];
        if (isset($_GET['ttc_test'])) {
            echo $_GET['ttc_test'] === '1'
                ? '<div class="notice notice-success"><p>Test email accepted by the mail server and sent to ' . esc_html(ttc_b_opt('admin_email', get_option('admin_email'))) . '. Check the inbox <strong>and spam folder</strong>.</p></div>'
                : '<div class="notice notice-error"><p>Test email FAILED. See the error in the &ldquo;Recent emails&rdquo; table below, then fix the SMTP settings.</p></div>';
        } ?>
<div class="wrap"><h1>Booking Settings</h1>
<form method="post" action="options.php"><?php settings_fields('ttc_book_group'); ?>
<table class="form-table">
<tr><th><label for="a">Send booking alerts to</label></th><td><input type="email" class="regular-text" id="a" name="ttc_book[admin_email]" value="<?php echo esc_attr(ttc_b_opt('admin_email', get_option('admin_email'))); ?>"></td></tr>
<tr><th colspan="2"><h2>Booking page content</h2><p class="description" style="font-weight:400">These control the heading and the side cards of the <code>/book/</code> page. Start a line with an emoji to change its icon (e.g. &#9889; Confirmed by email); lines without an emoji get a tick icon.</p></th></tr>
<tr><th>Page style</th><td><select name="ttc_book[style]"><option value="light" <?php selected(ttc_b_opt('style', 'light'), 'light'); ?>>Light (white cards)</option><option value="dark" <?php selected(ttc_b_opt('style', 'light'), 'dark'); ?>>Dark (matches the site)</option></select></td></tr>
<tr><th>Show first on the booking page</th><td><select name="ttc_book[def_filter]"><?php foreach (['free' => 'Free programs', 'all' => 'All programs', 'paid' => 'Paid programs', 'online' => 'Online programs', 'offline' => 'Offline programs'] as $k => $l) echo '<option value="' . $k . '"' . selected(ttc_b_opt('def_filter', 'free'), $k, false) . '>' . esc_html($l) . '</option>'; ?></select><p class="description">Which tab is selected when someone opens the booking page. Visitors can still click &ldquo;All&rdquo;. If no program matches, all programs are shown.</p></td></tr>
<tr><th><label for="bu">Booking page address</label></th><td><input type="url" class="regular-text" id="bu" name="ttc_book[book_url]" value="<?php echo esc_attr(ttc_b_opt_raw('book_url', '')); ?>" placeholder="auto-detected"><p class="description">Used to build the custom booking links. Leave empty to detect it automatically (normally yourdomain.com/book/).</p></td></tr>
<tr><th><label for="pb">Small badge</label></th><td><input type="text" class="regular-text" id="pb" name="ttc_book[pg_badge]" value="<?php echo esc_attr(ttc_b_opt_raw('pg_badge', 'Online booking')); ?>"></td></tr>
<tr><th><label for="pt">Heading</label></th><td><input type="text" class="large-text" id="pt" name="ttc_book[pg_title]" value="<?php echo esc_attr(ttc_b_opt_raw('pg_title', 'Book a training program')); ?>"></td></tr>
<tr><th><label for="ps">Sub-heading</label></th><td><textarea rows="2" class="large-text" id="ps" name="ttc_book[pg_sub]"><?php echo esc_textarea(ttc_b_opt_raw('pg_sub', 'Pick a program, choose your date and time, and confirm in a minute. Your confirmation arrives by email.')); ?></textarea></td></tr>
<tr><th><label for="pp">Sub-heading buttons <em>(one per line, with icon)</em></label></th><td><textarea rows="4" class="large-text" id="pp" name="ttc_book[pg_points]"><?php echo esc_textarea(ttc_b_opt_raw('pg_points', "Confirmed by email\nSecure payment\nNo sign-up needed")); ?></textarea></td></tr>
<tr><th><label for="ad">Address <span class="description">(card: Visit us)</span></label></th><td><textarea rows="3" class="large-text" id="ad" name="ttc_book[addr]"><?php echo esc_textarea(ttc_b_opt_raw('addr', '')); ?></textarea><p class="description">Programs with their own venue override this when selected.</p></td></tr>
<tr><th><label for="mp">Google Maps link</label></th><td><input type="url" class="regular-text" id="mp" name="ttc_book[maps]" value="<?php echo esc_attr(ttc_b_opt_raw('maps', '')); ?>" placeholder="optional: leave empty to search the address"></td></tr>
<tr><th><label for="ph">Contact number <span class="description">(card: Questions?)</span></label></th><td><input type="text" class="regular-text" id="ph" name="ttc_book[phone]" value="<?php echo esc_attr(ttc_b_opt_raw('phone', '')); ?>"></td></tr>
<tr><th><label for="ce">Contact email</label></th><td><input type="email" class="regular-text" id="ce" name="ttc_book[c_email]" value="<?php echo esc_attr(ttc_b_opt_raw('c_email', '')); ?>"> <span class="description">Shown to students. Separate from the alert email above.</span></td></tr>
<tr><th><label for="nt">Presenter notes card title</label></th><td><input type="text" class="regular-text" id="nt" name="ttc_book[notes_title]" value="<?php echo esc_attr(ttc_b_opt_raw('notes_title', 'Presenter notes')); ?>"></td></tr>
<tr><th><label for="ng">Presenter notes <em>(one per line)</em></label></th><td><textarea rows="4" class="large-text" id="ng" name="ttc_book[notes_global]"><?php echo esc_textarea(ttc_b_opt_raw('notes_global', '')); ?></textarea><p class="description">Page-wide notes. Each program can also have its own notes.</p></td></tr>
<tr><th><label for="ft">Footer lines</label></th><td><textarea rows="3" class="large-text" id="ft" name="ttc_book[foot]"><?php echo esc_textarea(ttc_b_opt_raw('foot', "Payments are processed securely by our payment partner.\nYour name, phone and email are used only for this booking and its receipt.")); ?></textarea></td></tr>
<tr><th>Footer links</th><td><input type="url" class="regular-text" name="ttc_book[terms_url]" value="<?php echo esc_attr(ttc_b_opt_raw('terms_url', '')); ?>" placeholder="Terms page URL"><br><input type="url" class="regular-text" name="ttc_book[refund_url]" value="<?php echo esc_attr(ttc_b_opt_raw('refund_url', '')); ?>" placeholder="Refunds & cancellation page URL"><br><input type="url" class="regular-text" name="ttc_book[privacy_url]" value="<?php echo esc_attr(ttc_b_opt_raw('privacy_url', '')); ?>" placeholder="Privacy policy page URL"></td></tr>
<tr><th colspan="2"><h2>Email delivery (SMTP)</h2><p class="description" style="font-weight:400">Most web hosts block or spam-filter the default PHP mail, so booking emails silently never arrive. Fix: in cPanel &rarr; Email Accounts create a mailbox such as <code>bookings@yourdomain.com</code>, then enter its details below. Typical cPanel values: host <code>mail.yourdomain.com</code>, port <code>465</code> with SSL (or <code>587</code> with TLS), username = the full email address. Use the same address as &ldquo;From email&rdquo;.</p></th></tr>
<tr><th>Use SMTP</th><td><label><input type="checkbox" name="ttc_book[smtp_on]" value="1" <?php checked(ttc_b_opt('smtp_on', 0)); ?>> Send all website emails through this mailbox</label></td></tr>
<tr><th><label for="sh">SMTP host</label></th><td><input type="text" class="regular-text" id="sh" name="ttc_book[smtp_host]" value="<?php echo esc_attr(ttc_b_opt('smtp_host')); ?>" placeholder="mail.yourdomain.com" autocomplete="off"></td></tr>
<tr><th><label for="sp">Port / security</label></th><td><input type="number" id="sp" style="width:90px" name="ttc_book[smtp_port]" value="<?php echo (int) ttc_b_opt('smtp_port', 587); ?>"> <select name="ttc_book[smtp_enc]"><?php foreach (['ssl' => 'SSL (port 465)', 'tls' => 'TLS / STARTTLS (port 587)', 'none' => 'None (port 25)'] as $k => $l) echo '<option value="' . $k . '"' . selected(ttc_b_opt('smtp_enc', 'tls'), $k, false) . '>' . esc_html($l) . '</option>'; ?></select></td></tr>
<tr><th><label for="su">Username</label></th><td><input type="text" class="regular-text" id="su" name="ttc_book[smtp_user]" value="<?php echo esc_attr(ttc_b_opt('smtp_user')); ?>" placeholder="bookings@yourdomain.com" autocomplete="off"></td></tr>
<tr><th><label for="sw">Password</label></th><td><input type="password" class="regular-text" id="sw" name="ttc_book[smtp_pass]" value="" placeholder="<?php echo $hasp ? 'Saved (leave blank to keep)' : 'Mailbox password'; ?>" autocomplete="new-password"></td></tr>
<tr><th><label for="fe">From email</label></th><td><input type="email" class="regular-text" id="fe" name="ttc_book[from_email]" value="<?php echo esc_attr(ttc_b_opt('from_email')); ?>" placeholder="bookings@yourdomain.com"></td></tr>
<tr><th><label for="fn">From name</label></th><td><input type="text" class="regular-text" id="fn" name="ttc_book[from_name]" value="<?php echo esc_attr(ttc_b_opt('from_name')); ?>" placeholder="ThanksToChart"></td></tr>
<tr><th colspan="2"><h2>Razorpay (paid programs)</h2><p class="description" style="font-weight:400">Leave blank to take paid bookings manually: the booking is saved as Pending and you confirm it from Bookings after the student pays you (UPI / WhatsApp). Use the Key ID and Key Secret from Razorpay Dashboard &rarr; Account &amp; Settings &rarr; API Keys (start with Test keys).</p></th></tr>
<tr><th><label for="k">Key ID</label></th><td><input type="text" class="regular-text" id="k" name="ttc_book[rz_key]" value="<?php echo esc_attr(ttc_b_opt('rz_key')); ?>" placeholder="rzp_test_xxxxxxxx" autocomplete="off"></td></tr>
<tr><th><label for="s">Key Secret</label></th><td><input type="password" class="regular-text" id="s" name="ttc_book[rz_secret]" value="" placeholder="<?php echo $has ? 'Saved (leave blank to keep)' : 'Enter secret'; ?>" autocomplete="new-password"></td></tr>
<tr><th><label for="h">Hold unpaid seat (minutes)</label></th><td><input type="number" min="5" max="120" id="h" name="ttc_book[hold_min]" value="<?php echo (int) ttc_b_opt('hold_min', 20); ?>"> <span class="description">How long a seat stays reserved while the student is paying.</span></td></tr>
<tr><th><label for="m">Manual payment message</label></th><td><textarea rows="3" class="large-text" id="m" name="ttc_book[manual_note]"><?php echo esc_textarea(ttc_b_opt('manual_note', 'We will contact you shortly with payment details to confirm your seat.')); ?></textarea></td></tr>
<tr><th><label for="n">Success message</label></th><td><textarea rows="2" class="large-text" id="n" name="ttc_book[success_note]"><?php echo esc_textarea(ttc_b_opt('success_note', 'A confirmation email has been sent to you.')); ?></textarea></td></tr>
</table><?php submit_button(); ?></form>
<hr><h2>Test &amp; recent emails</h2>
<p>After saving the settings above, send a test to check that email really leaves your site.</p>
<form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>"><input type="hidden" name="action" value="ttc_test_mail"><?php wp_nonce_field('ttc_test_mail'); submit_button('Send test email', 'secondary', 'submit', false); ?></form>
<table class="widefat striped" style="max-width:980px;margin-top:14px"><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Result</th></tr></thead><tbody>
<?php if (!$log) echo '<tr><td colspan="4">No emails sent yet.</td></tr>';
foreach ($log as $r) echo '<tr><td>' . esc_html(wp_date('j M, g:i A', $r['t'])) . '</td><td>' . esc_html($r['to']) . '</td><td>' . esc_html($r['s']) . '</td><td>' . ($r['ok'] ? '<span style="color:#1a7f37">Accepted</span>' : '<span style="color:#b32d2e"><strong>Failed</strong>: ' . esc_html($r['e']) . '</span>') . '</td></tr>'; ?>
</tbody></table>
<p class="description">&ldquo;Accepted&rdquo; means the mail server took the message. If it says Accepted but nothing arrives, check spam and make sure SPF/DKIM are enabled for your domain in cPanel &rarr; Email Deliverability.</p>
</div>
<?php });
});


/* ================= custom booking links ================= */
add_action('add_meta_boxes', function () {
    add_meta_box('ttc_links', 'Booking link', 'ttc_b_links_box', 'ttc_program', 'side', 'high');
});
function ttc_b_links_box($post) {
    wp_nonce_field('ttc_slug_save', 'ttc_slug_nonce');
    if ($post->post_status === 'auto-draft') { echo '<p>Save the program first to get its direct link.</p>'; return; }
    $slug = $post->post_name !== '' ? $post->post_name : sanitize_title($post->post_title);
    $url = ttc_b_link('program=' . rawurlencode($slug));
    $title = get_the_title($post);
    echo '<p><label><strong>Link name</strong><br><input type="text" class="widefat" name="ttc_slug" value="' . esc_attr($slug) . '"></label></p>';
    echo '<p class="description">Letters, numbers and dashes. If you change it, links already sent stop working.</p>';
    echo '<p><strong>Direct link</strong> (shows only this program)<br><input type="text" readonly class="widefat ttc-cp" value="' . esc_attr($url) . '"> <button type="button" class="button ttc-cpb">Copy link</button></p>';
    echo '<p><strong>Ready-to-send message</strong><br><textarea readonly rows="3" class="widefat ttc-cp">' . esc_textarea('Book ' . $title . ': ' . $url) . '</textarea> <button type="button" class="button ttc-cpb">Copy message</button></p>';
    if ($post->post_status !== 'publish') echo '<p class="description" style="color:#b32d2e">This program is not published yet, so the link will not work until you publish it.</p>';
    echo '<p class="description">More links (free only, paid only, online only, several programs): Training Programs &rarr; Booking Links.</p>';
}
add_action('save_post_ttc_program', function ($id) {
    if (!isset($_POST['ttc_slug_nonce']) || !wp_verify_nonce(sanitize_text_field(wp_unslash($_POST['ttc_slug_nonce'])), 'ttc_slug_save')) return;
    if ((defined('DOING_AUTOSAVE') && DOING_AUTOSAVE) || !current_user_can('edit_post', $id)) return;
    $new = sanitize_title(wp_unslash($_POST['ttc_slug'] ?? ''));
    $post = get_post($id);
    if ($new === '' || !$post || $new === $post->post_name) return;
    $new = wp_unique_post_slug($new, $id, $post->post_status, 'ttc_program', 0);
    global $wpdb;
    $wpdb->update($wpdb->posts, ['post_name' => $new], ['ID' => $id], ['%s'], ['%d']);
    clean_post_cache($id);
}, 20);
function ttc_b_copy_script() {
    echo '<script>document.addEventListener("click",function(e){var b=e.target.closest(".ttc-cpb");if(!b)return;e.preventDefault();var f=b.previousElementSibling;while(f&&!f.classList.contains("ttc-cp"))f=f.previousElementSibling;if(!f)return;f.select();var t=f.value,d=function(){var o=b.textContent;b.textContent="Copied!";setTimeout(function(){b.textContent=o},1400)};if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(t).then(d)}else{document.execCommand("copy");d()}});</script>';
}
add_action('admin_footer', function () {
    $s = function_exists('get_current_screen') ? get_current_screen() : null;
    if ($s && (($s->post_type === 'ttc_program' && $s->base === 'post') || strpos((string) $s->id, 'ttc-book-links') !== false)) ttc_b_copy_script();
});
add_action('admin_menu', function () {
    add_submenu_page('edit.php?post_type=ttc_program', 'Booking Links', 'Booking Links', 'edit_posts', 'ttc-book-links', 'ttc_b_links_page');
});
function ttc_b_links_page() {
    $progs = [];
    foreach (get_posts(['post_type' => 'ttc_program', 'post_status' => 'publish', 'numberposts' => -1, 'orderby' => ['menu_order' => 'ASC', 'title' => 'ASC']]) as $p) {
        $x = ttc_b_prog($p);
        if ($x) $progs[] = $x;
    }
    $row = function ($label, $url, $note = '') {
        echo '<tr><td>' . $label . ($note !== '' ? '<br><small>' . $note . '</small>' : '') . '</td><td style="width:55%"><input type="text" readonly class="widefat ttc-cp" value="' . esc_attr($url) . '"></td><td><button type="button" class="button ttc-cpb">Copy</button> <a class="button" target="_blank" rel="noopener" href="' . esc_url($url) . '">Open</a></td></tr>';
    };
    echo '<div class="wrap"><h1>Booking Links</h1><p>Use these links in WhatsApp replies, emails, Instagram, YouTube descriptions or ads. Each link opens the booking page showing <strong>only</strong> the programs you choose.</p>';
    if (!$progs) { echo '<p>No published programs yet. Add one under Training Programs &rarr; Add Program.</p></div>'; return; }
    echo '<h2>One program</h2><table class="widefat striped"><thead><tr><th>Program</th><th>Link</th><th></th></tr></thead><tbody>';
    $lines = [];
    foreach ($progs as $x) {
        $u = ttc_b_link('program=' . rawurlencode($x['slug']));
        $fee = $x['price'] > 0 ? 'Paid' . ($x['mrp'] > 0 ? ' (' . $x['pct'] . '% off)' : '') : 'Free';
        $row('<strong>' . esc_html($x['title']) . '</strong>', $u, esc_html(ucfirst($x['mode']) . ' &middot; ' . $fee));
        $lines[] = $x['title'] . ': ' . $u;
    }
    echo '</tbody></table>';
    echo '<h2>Groups of programs</h2><table class="widefat striped"><thead><tr><th>Shows</th><th>Link</th><th></th></tr></thead><tbody>';
    $groups = ['free' => 'All free programs', 'paid' => 'All paid programs', 'online' => 'All online programs', 'offline' => 'All offline programs', 'free,online' => 'Free + online', 'paid,online' => 'Paid + online', 'free,offline' => 'Free + offline', 'paid,offline' => 'Paid + offline'];
    foreach ($groups as $k => $label) {
        $tk = ttc_b_tokens($k);
        $n = count(array_filter($progs, function ($x) use ($tk) { return ttc_b_match($x, $tk); }));
        if ($n === 0) { echo '<tr><td>' . esc_html($label) . '<br><small>no matching program yet</small></td><td colspan="2"><em>&mdash;</em></td></tr>'; continue; }
        $row(esc_html($label), ttc_b_link('show=' . $k), $n . ' program' . ($n > 1 ? 's' : ''));
    }
    echo '</tbody></table>';
    echo '<h2>Build your own link</h2><p>Tick the programs to show together:</p><div id="ttc-build" style="margin-bottom:8px">';
    foreach ($progs as $x) echo '<label style="display:block;margin:3px 0"><input type="checkbox" value="' . esc_attr($x['slug']) . '"> ' . esc_html($x['title']) . '</label>';
    echo '</div><p><input type="text" readonly id="ttc-built" class="large-text ttc-cp" placeholder="Tick at least one program"> <button type="button" class="button ttc-cpb">Copy</button></p>';
    echo '<h2>Message with all links</h2><p><textarea readonly rows="' . min(12, count($lines) + 1) . '" class="large-text ttc-cp">' . esc_textarea(implode("\n", $lines)) . '</textarea> <button type="button" class="button ttc-cpb">Copy</button></p>';
    echo '<p class="description">The booking page address is detected automatically. You can set it manually under Training Programs &rarr; Booking Settings &rarr; Booking page content.</p>';
    echo '<script>(function(){var b=document.getElementById("ttc-build"),o=document.getElementById("ttc-built"),base=' . wp_json_encode(ttc_b_book_url()) . ';b.addEventListener("change",function(){var s=[].map.call(b.querySelectorAll("input:checked"),function(x){return x.value});o.value=s.length?base+(base.indexOf("?")<0?"?":"&")+(s.length==1?"program=":"programs=")+s.map(encodeURIComponent).join(","):""})})();</script></div>';
}
