<?php

/** The local shop sends every e-mail to the local mailbox at http://localhost:8025, and nowhere else. It also lists them for the checks. */
add_action('phpmailer_init', function ($mailer): void {
    $mailer->isSMTP();
    $mailer->Host = 'mailbox';
    $mailer->Port = 1025;
    $mailer->SMTPAuth = false;
    $mailer->SMTPAutoTLS = false;
});
add_filter('wp_mail_from', fn () => 'hello@f8supply.example');
add_filter('wp_mail_from_name', fn () => wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES));
add_action('wp_mail_succeeded', function (array $mail): void {
    foreach ((array) $mail['to'] as $to) {
        update_option('wispExampleMail', [...get_option('wispExampleMail', []), ['to' => $to, 'subject' => $mail['subject'], 'message' => $mail['message']]], false);
    }
});
