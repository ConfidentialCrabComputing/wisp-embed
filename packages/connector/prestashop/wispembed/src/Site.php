<?php

namespace Wisp\Embed;

use Context;
use Tools;

/** The scripts of the two Assistants, and the bar that the team sees on the shop before visitors do. */
final class Site
{
    private const NOTICES = [
        'en' => [
            'connected' => ['Your shop is connected to Wisp', 'Your two assistants are up to date.'],
            'shown' => ['Your visitors now see the assistant', 'You can hide it again from Wisp, in your back office.'],
            'cancelled' => ['Cancelled', 'Nothing changed on your shop. To start again, open Wisp in your back office.'],
            'connectFailed' => ['The connection did not finish', 'Start it again from Wisp, in your back office. Come back within an hour, in the same browser.'],
            'left' => ['Your shop is disconnected', 'Both assistants are off. To connect it again, open Wisp in your back office.'],
            'leaveFailed' => ['The disconnection did not finish', 'Start it again from Wisp, in your back office.'],
        ],
        'fr' => [
            'connected' => ['Votre boutique est reliée à Wisp', 'Vos deux assistants sont à jour.'],
            'shown' => ['Vos visiteurs voient maintenant l’assistant', 'Vous pouvez le cacher depuis Wisp, dans votre back-office.'],
            'cancelled' => ['Annulé', 'Rien n’a changé dans votre boutique. Pour recommencer, ouvrez Wisp dans votre back-office.'],
            'connectFailed' => ['La connexion n’est pas terminée', 'Recommencez depuis Wisp, dans votre back-office. Revenez en moins d’une heure, avec le même navigateur.'],
            'left' => ['Votre boutique est déconnectée', 'Les deux assistants sont éteints. Pour la relier, ouvrez Wisp dans votre back-office.'],
            'leaveFailed' => ['La déconnexion n’est pas terminée', 'Recommencez depuis Wisp, dans votre back-office.'],
        ],
    ];
    private const BAR_STYLE = '<style>#wispPreview{position:fixed;left:16px;bottom:16px;z-index:99990;box-sizing:border-box;width:min(400px,calc(100vw - 112px));padding:16px 18px;border-radius:14px;background:#1c1b19;color:#fff;font:400 15px/1.45 system-ui,sans-serif;box-shadow:0 12px 40px #0004}#wispPreview p{margin:0;color:#fff}#wispPreview form{margin:12px 0 0}#wispPreview button{margin:0;padding:10px 16px;border:0;border-radius:99px;background:#ffc16d;color:#1c1b19;font:600 15px/1.3 system-ui,sans-serif;cursor:pointer}#wispPreview button:focus-visible{outline:3px solid #fff;outline-offset:2px}</style>';

    private static function tag(string $source, array $attributes = []): string
    {
        $text = '';
        foreach ($attributes as $name => $value) {
            $text .= ' ' . $name . '="' . htmlspecialchars((string) $value) . '"';
        }
        return '<script defer src="' . htmlspecialchars($source) . "\"$text></script>";
    }

    public static function scripts(string $path): string
    {
        $connection = Connection::current();
        $isTeam = Connection::teamMember() > 0;
        $notice = '';
        if ($isTeam) {
            $notice = self::notice((string) Tools::getValue('wispNotice'));
        }
        if (!$connection || (!Connection::isShown() && !$isTeam)) {
            return $notice;
        }
        $scripts = self::tag(WISP_EMBED_PANEL . "/embed/v1/{$connection['installationID']}.js", ['referrerpolicy' => 'no-referrer']);
        $scripts .= self::tag("{$path}assets/site.js?v=" . VERSION, ['data-base' => Connection::shopAddress('api', ['route' => '']), 'data-reads' => 'readStock', 'data-cart' => 'connector']);
        if ($notice !== '' && Tools::getValue('wispNotice') !== 'connected') {
            return $scripts . $notice;
        }
        if (Connection::isShown()) {
            return $scripts . $notice;
        }
        return $scripts . self::preview();
    }

    /** What the Console just answered, for the person of the team who comes back from it. */
    private static function notice(string $name): string
    {
        $locale = 'en';
        if (Context::getContext()->language->iso_code === 'fr') {
            $locale = 'fr';
        }
        $found = self::NOTICES[$locale][$name] ?? null;
        if (!$found) {
            return '';
        }
        return "<aside id=\"wispPreview\" role=\"status\" aria-label=\"Wisp\"><p><strong>$found[0]</strong><br>$found[1]</p></aside>" . self::BAR_STYLE;
    }

    private static function preview(): string
    {
        [$title, $text, $show] = ['Only your team sees this assistant', 'Open it and try it as a visitor would. Your visitors see nothing yet.', 'Show it to my visitors'];
        if (Context::getContext()->language->iso_code === 'fr') {
            [$title, $text, $show] = ['Seule votre équipe voit cet assistant', 'Ouvrez-le et essayez-le comme un visiteur. Vos visiteurs ne voient encore rien.', 'Le montrer à mes visiteurs'];
        }
        $address = htmlspecialchars(Connection::shopAddress('link'));
        return "<aside id=\"wispPreview\" aria-label=\"Wisp\"><p><strong>$title</strong><br>$text</p><form method=\"post\" action=\"$address\"><input type=\"hidden\" name=\"show\" value=\"1\"><button>$show</button></form></aside>"
            . self::BAR_STYLE;
    }

    /** What the staff Assistant needs on every page of the back office. */
    public static function staffScripts(string $path, Context $context): string
    {
        $connection = Connection::current();
        $locale = 'en';
        if ($context->language->iso_code === 'fr') {
            $locale = 'fr';
        }
        $link = $context->link;
        $screens = [];
        foreach (['products' => 'AdminProducts', 'orders' => 'AdminOrders', 'coupons' => 'AdminCartRules', 'pages' => 'AdminCmsContent', 'wisp' => 'AdminWispEmbed'] as $name => $screen) {
            if (Rights::may($screen, 'READ')) {
                $screens[$name] = $link->getAdminLink($screen);
            }
        }
        $settings = ['pack' => 'prestashop', 'showsProducts' => Tools::getValue('controller') === 'AdminWispEmbed', 'screens' => $screens, 'screen' => self::described($context), 'base' => $link->getAdminLink('AdminWispEmbed', true, [], ['ajax' => 1, 'action' => 'api']) . '&route=', 'nonce' => '', 'serviceURL' => WISP_EMBED_SERVICE, 'assistantID' => $connection['staffAssistantID'], 'locale' => $locale];
        return '<style>#wispStaff { --wisp-top: 52px; } @media (min-width: 1100px) { .wispStaffOpen #main, .wispStaffOpen #content.bootstrap { margin-right: 360px; } } @media (min-width: 1500px) { .wispStaffOpen #main, .wispStaffOpen #content.bootstrap { margin-right: 410px; } }</style>'
            . '<script>try { document.documentElement.classList.toggle("wispStaffOpen", sessionStorage.getItem("wispStaffOpen") !== null && matchMedia("(min-width: 1100px)").matches); } catch {} window.wispStaff = ' . json_encode($settings, JSON_HEX_TAG | JSON_HEX_AMP) . ';</script>'
            . self::tag("{$path}assets/staff.js?v=" . VERSION);
    }

    /** Tells the Assistant where the person is, never who a buyer is. */
    private static function described(Context $context): string
    {
        $employee = $context->employee;
        $today = "You talk with $employee->firstname $employee->lastname, of the team. Today is " . date('l Y-m-d') . '.';
        $address = (string) ($_SERVER['REQUEST_URI'] ?? '');
        if (preg_match('/\/products(?:-v2)?\/(\d+)/', $address, $found)) {
            return "$today The screen is the page of the product whose id is $found[1]. A request that names no product is about this one: do not ask which.";
        }
        if (preg_match('/\/orders\/(\d+)\/view/', $address, $found)) {
            return "$today The screen is the order whose id is $found[1]. A request that names no order is about this one: do not ask which.";
        }
        return "$today The screen shows no product and no order.";
    }
}
