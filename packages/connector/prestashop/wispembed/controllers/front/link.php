<?php

use Wisp\Embed\Connection;
use Wisp\Embed\Rights;

/** Where the Console sends the person back, and where the bar of the team shows the Assistant to visitors. */
class WispembedLinkModuleFrontController extends ModuleFrontController
{
    public function initContent(): void
    {
        $home = $this->context->link->getBaseLink();
        if (!Rights::isStill(Connection::teamMember(), 'DELETE')) {
            Tools::redirect($home);
        }
        if ($_SERVER['REQUEST_METHOD'] === 'POST' && Tools::getValue('show') === '1' && ($_SERVER['HTTP_ORIGIN'] ?? '') === Connection::siteOrigin()) {
            Connection::show(true);
            Tools::redirect("$home?wispNotice=shown");
        }
        if (Tools::getValue('disconnected') === '1') {
            $notice = 'leaveFailed';
            if (Connection::left((string) Tools::getValue('state'))) {
                $notice = 'left';
            }
            Tools::redirect("$home?wispNotice=$notice");
        }
        if ((string) Tools::getValue('state') !== '') {
            $notice = 'connectFailed';
            if (Connection::finish(array_map('strval', array_filter(Tools::getAllValues(), 'is_scalar')))) {
                $notice = 'connected';
            }
            Tools::redirect("$home?wispNotice=$notice");
        }
        if (Tools::getValue('wispNotice') === 'cancelled') {
            Tools::redirect("$home?wispNotice=cancelled");
        }
        Tools::redirect($home);
    }
}
