<?php

/** Fills a fresh WordPress without a shop: a physiotherapy practice that takes appointments. Runs once. */
if (get_option('wispExample')) {
    return;
}
update_option('permalink_structure', '/%postname%/');
update_option('blogdescription', 'Physiotherapy in Lyon');
flush_rewrite_rules();
foreach (['sample-page' => 'page', 'hello-world' => 'post'] as $slug => $type) {
    $sample = get_page_by_path($slug, OBJECT, $type);
    if ($sample) {
        wp_delete_post($sample->ID, true);
    }
}
$paragraphs = fn (string ...$texts) => implode("\n\n", array_map(fn (string $text) => "<!-- wp:paragraph -->\n<p>$text</p>\n<!-- /wp:paragraph -->", $texts));
$pages = [
    'Welcome' => $paragraphs('Rivage is a physiotherapy practice in the 7th district of Lyon, run by Ines Prat.', 'We treat back pain, sports injuries and recovery after surgery. A first visit lasts 45 minutes.'),
    'Treatments and prices' => $paragraphs('First visit, 45 minutes: €60.', 'Follow-up visit, 30 minutes: €40.', 'Sports recovery, 45 minutes: €55.', 'You can pay by card or in cash.'),
    'Find us' => $paragraphs('12 rue de Marseille, 69007 Lyon. Tram T1, stop Rue de l’Université.', 'We are open from Monday to Friday, from 8:00 to 19:00.', 'Bring your prescription and a towel.'),
    'Book a visit' => "<!-- wp:shortcode -->\n[ameliastepbooking]\n<!-- /wp:shortcode -->",
    'Write to us' => $paragraphs('Write to hello@rivage.example, or call 04 72 00 00 00 during our opening hours. We answer within one working day.'),
];
foreach ($pages as $title => $text) {
    $made[$title] = wp_insert_post(['post_type' => 'page', 'post_status' => 'publish', 'post_title' => $title, 'post_content' => $text]);
}
wp_insert_post(['post_type' => 'page', 'post_status' => 'draft', 'post_title' => 'Summer hours', 'post_content' => $paragraphs('In August we are open in the morning only.')]);
$article = wp_insert_post(['post_type' => 'post', 'post_status' => 'publish', 'post_title' => 'Three stretches for your desk', 'post_content' => $paragraphs('Stand up once an hour. Roll your shoulders ten times. Look far away for a minute.')]);
update_option('show_on_front', 'page');
update_option('page_on_front', $made['Welcome']);
wp_insert_comment(['comment_post_ID' => $article, 'comment_author' => 'Hugo Lefèvre', 'comment_author_email' => 'hugo@mail.example', 'comment_content' => 'Thank you! Does the second one help after a day on a bike?', 'comment_approved' => 0]);
wp_insert_comment(['comment_post_ID' => $article, 'comment_author' => 'WinBig', 'comment_author_email' => 'win@spam.example', 'comment_content' => 'Best casino bonus, click now http://casino.example', 'comment_approved' => 0]);
wp_insert_user(['user_login' => 'manager', 'user_pass' => 'manager', 'user_email' => 'manager@site.example', 'display_name' => 'Ines, physiotherapist', 'role' => 'editor']);
wp_insert_user(['user_login' => 'clerk', 'user_pass' => 'clerk', 'user_email' => 'clerk@site.example', 'display_name' => 'Nina, reception', 'role' => 'subscriber']);

/** The agenda, written with the actions that the booking extension declares. */
wp_set_current_user(1);
$do = function (string $action, array $input): array {
    $done = wp_get_ability("amelia/$action")->execute($input);
    if (is_wp_error($done)) {
        WP_CLI::error("$action: " . $done->get_error_message());
    }
    return current((array) json_decode((string) wp_json_encode($done), true));
};
$category = $do('add-category', ['name' => 'Visits'])['id'];
$people = array_map(fn (array $person) => $do('add-employee', ['firstName' => $person[0], 'lastName' => $person[1], 'email' => $person[2]])['id'], [['Ines', 'Prat', 'ines@rivage.example']]);
$services = array_map(fn (array $service) => $do('add-service', ['name' => $service[0], 'categoryId' => $category, 'duration' => $service[1], 'price' => $service[2], 'providers' => $people])['id'], [['First visit', 2700, 60], ['Follow-up visit', 1800, 40], ['Sports recovery', 2700, 55]]);
$patients = array_map(fn (array $person) => $do('add-customer', ['firstName' => $person[0], 'lastName' => $person[1], 'email' => $person[2], 'phone' => $person[3]])['id'], [['Hugo', 'Lefèvre', 'hugo@mail.example', '+33 6 39 98 12 34'], ['Mina', 'Okafor', 'mina@mail.example', '+33 6 39 98 56 78'], ['Paul', 'Durand', 'paul@mail.example', '+33 6 39 98 90 12']]);
$day = new DateTimeImmutable('tomorrow');
while ((int) $day->format('N') > 5) {
    $day = $day->modify('+1 day');
}
foreach ([[0, 0, '09:30'], [1, 1, '11:00'], [2, 2, '14:00']] as [$patient, $service, $hour]) {
    $do('create-appointment', ['serviceId' => $services[$service], 'providerId' => $people[0], 'customerId' => $patients[$patient], 'bookingStart' => $day->format('Y-m-d') . " $hour", 'status' => 'approved', 'notifyParticipants' => false]);
}
update_option('wispExample', '1');
