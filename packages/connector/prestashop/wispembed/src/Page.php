<?php

namespace Wisp\Embed;

use Context;

/** The Wisp page of the back office. */
final class Page
{
    private static function text(string $words): string
    {
        return htmlspecialchars($words);
    }

    private static function button(string $action, string $label, string $look = 'btn-default', array $fields = []): string
    {
        $inputs = '<input type="hidden" name="wisp" value="' . self::text($action) . '">';
        foreach ($fields as $name => $value) {
            $inputs .= '<input type="hidden" name="' . self::text($name) . '" value="' . self::text($value) . '">';
        }
        return '<form method="post" style="display:inline-block;margin:0 8px 8px 0;vertical-align:top">' . $inputs . '<button class="btn ' . $look . '">' . self::text($label) . '</button></form>';
    }

    private static function panel(string $title, string $body): string
    {
        return '<div class="panel"><h3 style="margin-top:0;padding-left:0">' . self::text($title) . "</h3>$body</div>";
    }

    public static function show(): string
    {
        if (!Connection::current()) {
            return self::welcome();
        }
        $isOwner = Rights::isOwner();
        $page = '';
        if ($isOwner) {
            $page .= self::onSite() . self::actions();
        }
        $page .= self::changes();
        if ($isOwner) {
            $page .= self::panel('Connection', '<p id="wispCheck">Checking…</p><details><summary>Disconnect…</summary><p><strong>What stops:</strong> both assistants disappear, also on pages that are open. Wisp opens and asks you to confirm. Nothing stops before that.</p>' . self::button('disconnect', 'Disconnect my shop', 'btn-danger') . '<p>Does Wisp not open, or have you lost your account there? Turn both assistants off in this shop only. You can finish at Wisp later.</p>' . self::button('turnOff', 'Turn off here only') . '</details>');
        }
        return $page;
    }

    private static function welcome(): string
    {
        $page = '';
        $leaving = Connection::leavingAddress();
        if ($leaving !== '' && Rights::isOwner()) {
            $page .= '<div class="alert alert-warning"><p><strong>One step is left.</strong> Both assistants are gone from your shop. Wisp still keeps them ready for it until you turn them off there.</p><p><a class="btn btn-default" href="' . self::text($leaving) . '">Turn them off in Wisp</a></p></div>';
        }
        $body = '<p><strong>One on your shop, for your visitors.</strong> It answers from your public pages and your live stock, shows products and fills the basket. It never sees an order or a customer.</p>'
            . '<p><strong>One here, for you and your team.</strong> It prepares changes: prices, stock, sales, promo codes, orders, and what your other modules allow. Nothing changes before one of you approves it. The names of your customers stay hidden from it.</p>'
            . '<ol><li>You sign in to Wisp with your e-mail.</li><li>You press one button, and confirm with your fingerprint, your face or the code of your device.</li><li>You come back to your shop and try your assistant there. Only your team sees it, until you show it to your visitors.</li></ol>';
        if (!Rights::isOwner()) {
            return $page . self::panel('Two assistants for your shop', "$body<p><strong>Ask the owner of the shop to connect it.</strong></p>");
        }
        if (!function_exists('sodium_crypto_sign_keypair')) {
            return $page . self::panel('Two assistants for your shop', "$body<div class=\"alert alert-danger\">This server lacks the PHP sodium extension. Ask your host to turn it on.</div>");
        }
        return $page . self::panel('Two assistants for your shop', $body . self::button('connect', 'Connect to Wisp', 'btn-primary btn-lg'));
    }

    private static function onSite(): string
    {
        $body = '';
        if (Connection::isOutdated()) {
            $body .= '<div class="alert alert-info"><p><strong>Your assistants can do more now.</strong> This version of the module brings new tools. Your colours and conversations stay.</p>' . self::button('connect', 'Update my assistants', 'btn-primary') . '</div>';
        }
        $shop = '<a href="' . self::text(Context::getContext()->link->getBaseLink()) . '" target="_blank" rel="noreferrer">See my shop</a>';
        if (Connection::isShown()) {
            $body .= "<p><strong>Your visitors see it.</strong> $shop</p>" . self::button('hide', 'Hide it from visitors');
        } else {
            $body .= "<p><strong>Only your team sees it.</strong> $shop to try it, then decide.</p>" . self::button('show', 'Show it to my visitors', 'btn-primary');
        }
        $body .= '<a class="btn btn-default" style="margin-bottom:8px;vertical-align:top" href="' . self::text(Connection::consoleAddress('appearance')) . '" target="_blank" rel="noreferrer">Change its colours and its words</a>';
        return self::panel('The assistant on your shop', $body);
    }

    private static function actions(): string
    {
        $body = '<p>PrestaShop and your modules declare these actions. Your assistant reads with the first ones, and prepares a card for the others: a person approves each change. What deletes, or touches payments, access or settings, starts turned off.</p><form method="post"><input type="hidden" name="wisp" value="actions">';
        foreach (Actions::engine()->choices() as $source => $actions) {
            $on = count(array_filter($actions, fn (array $action) => $action['isOn']));
            $body .= '<details style="border-top:1px solid #ddd;padding:10px 0"><summary style="cursor:pointer"><strong>' . self::text($source) . '</strong> ' . self::text("$on of " . count($actions) . ' on') . '</summary>';
            usort($actions, fn (array $left, array $right) => $right['isRead'] <=> $left['isRead']);
            $body .= implode('', array_map([self::class, 'action'], $actions)) . '</details>';
        }
        return self::panel('What your assistant can do here', "$body<p style=\"margin-top:12px\"><button class=\"btn btn-primary\">Save</button></p></form>");
    }

    private static function action(array $action): string
    {
        $level = 'Prepares a card';
        if ($action['isRead']) {
            $level = 'Reads';
        }
        if ($action['isRisky']) {
            $level .= ', sensitive';
        }
        $checked = '';
        if ($action['isOn']) {
            $checked = ' checked';
        }
        return '<label style="display:grid;grid-template-columns:24px 1fr;padding:6px 0;font-weight:400"><input type="checkbox" name="on[]" value="' . self::text($action['name']) . "\"$checked><span><strong>" . self::text($action['label']) . '</strong> <span class="text-muted">' . self::text($level) . '</span><br>' . self::text(mb_strimwidth($action['about'], 0, 180, '…')) . '</span></label>';
    }

    private static function changes(): string
    {
        $entries = Proposals::entries();
        if (!$entries) {
            return self::panel('Changes made with Wisp', '<p>Every change that you approve is written here, with the name of the person. It can be undone when PrestaShop allows it.</p>');
        }
        $rows = '';
        foreach ($entries as $entry) {
            $title = $entry['title'];
            if ($entry['undone']) {
                $title = "Taken back: $title";
            }
            $undo = '';
            if ($entry['undoable'] && !$entry['undone']) {
                $undo = self::button('undo', 'Undo', 'btn-default btn-sm', ['entryID' => $entry['entryID']]);
            }
            $rows .= '<tr><td>' . self::text($title) . '</td><td>' . self::text($entry['staffName']) . '</td><td>' . self::text(date('j M Y, H:i', (int) strtotime($entry['at']))) . "</td><td>$undo</td></tr>";
        }
        return self::panel('Changes made with Wisp', "<table class=\"table\"><thead><tr><th>Change</th><th>By</th><th>When</th><th></th></tr></thead><tbody>$rows</tbody></table>");
    }
}
