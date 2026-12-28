<?php

use Wisp\Embed\Actions;
use Wisp\Embed\API;
use Wisp\Embed\Connection;
use Wisp\Embed\Page;
use Wisp\Embed\Proposals;
use Wisp\Embed\Refusal;
use Wisp\Embed\Rights;

/** The Wisp page, and the routes that the Assistant of the team calls. PrestaShop checks the token and the right to see it first. */
class AdminWispEmbedController extends ModuleAdminController
{
    private const NOTICES = ['connected' => 'Your shop is connected.', 'shown' => 'Your visitors now see the assistant.', 'hidden' => 'Your visitors do not see the assistant any more. Your team still sees it on your shop.', 'off' => 'Both assistants are off in this shop.', 'actions' => 'Saved. Your assistant follows it from its next answer.', 'undone' => 'Undone.'];

    public function __construct()
    {
        $this->bootstrap = true;
        parent::__construct();
        $this->meta_title = 'Wisp';
    }

    public function postProcess(): void
    {
        $asked = (string) Tools::getValue('wisp');
        if ($asked === '' || $_SERVER['REQUEST_METHOD'] !== 'POST') {
            return;
        }
        $employeeID = (int) $this->context->employee->id;
        if ($asked === 'undo') {
            $this->undo();
            return;
        }
        if (!Rights::isOwner()) {
            $this->errors[] = 'Your role does not allow this.';
            return;
        }
        Connection::recognize($employeeID);
        if ($asked === 'connect') {
            Tools::redirect(Connection::begin($employeeID));
        }
        if ($asked === 'disconnect') {
            Connection::leave($employeeID);
            Tools::redirect(Connection::leavingAddress());
        }
        if ($asked === 'turnOff') {
            Connection::leave($employeeID);
            Connection::forget();
            $this->back('off');
        }
        if ($asked === 'show' || $asked === 'hide') {
            Connection::show($asked === 'show');
            $this->back(['show' => 'shown', 'hide' => 'hidden'][$asked]);
        }
        if ($asked === 'actions') {
            Actions::choose(array_map('strval', (array) Tools::getValue('on', [])));
            $this->back('actions');
        }
    }

    private function undo(): void
    {
        try {
            Proposals::undo((string) Tools::getValue('entryID'));
            $this->back('undone');
        } catch (Refusal) {
            $this->errors[] = 'Not undone: it changed since, and that change would be lost.';
        }
    }

    private function back(string $notice): void
    {
        Tools::redirectAdmin($this->context->link->getAdminLink('AdminWispEmbed', true, [], ['notice' => $notice]));
    }

    public function initContent(): void
    {
        parent::initContent();
        $notice = self::NOTICES[(string) Tools::getValue('notice')] ?? '';
        if ($notice !== '') {
            $this->confirmations[] = $notice;
        }
        if (Connection::current()) {
            Connection::recognize((int) $this->context->employee->id);
        }
        $this->context->smarty->assign('content', $this->content . Page::show());
    }

    public function displayAjaxApi(): void
    {
        API::answer(fn () => API::staff((string) Tools::getValue('route')));
    }
}
