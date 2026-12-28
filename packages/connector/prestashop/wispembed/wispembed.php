<?php

if (!defined('_PS_VERSION_')) {
    exit;
}

require_once __DIR__ . '/src/load.php';

use Wisp\Embed\Connection;
use Wisp\Embed\Site;
use Wisp\Embed\Store;

/** Two assistants for a PrestaShop: one on the shop for its visitors, one in the back office for the team. */
class Wispembed extends Module
{
    private const TAB = 'AdminWispEmbed';

    public function __construct()
    {
        $this->name = 'wispembed';
        $this->tab = 'administration';
        $this->version = Wisp\Embed\VERSION;
        $this->author = 'Wisp';
        $this->need_instance = 0;
        $this->bootstrap = true;
        $this->ps_versions_compliancy = ['min' => '9.0.0', 'max' => _PS_VERSION_];
        parent::__construct();
        $this->displayName = 'Wisp Embed';
        $this->description = 'An assistant on your shop, and one here for your team that prepares changes for you to approve.';
        $this->confirmUninstall = 'Both assistants leave your shop, and the list of changes made with Wisp is deleted.';
    }

    public function install(): bool
    {
        return parent::install() && Store::install() && $this->addTab() && $this->registerHook('displayBeforeBodyClosingTag') && $this->registerHook('displayBackOfficeHeader');
    }

    private function addTab(): bool
    {
        $tab = new Tab();
        $tab->class_name = self::TAB;
        $tab->module = $this->name;
        $tab->icon = 'chat';
        $tab->id_parent = (int) Tab::getIdFromClassName('IMPROVE');
        foreach (Language::getLanguages(false) as $language) {
            $tab->name[$language['id_lang']] = 'Wisp';
        }
        return $tab->add();
    }

    public function uninstall(): bool
    {
        $tabID = (int) Tab::getIdFromClassName(self::TAB);
        if ($tabID > 0) {
            (new Tab($tabID))->delete();
        }
        Store::remove();
        return parent::uninstall();
    }

    public function getContent(): void
    {
        Tools::redirectAdmin($this->context->link->getAdminLink(self::TAB));
    }

    public function hookDisplayBeforeBodyClosingTag(): string
    {
        return Site::scripts($this->_path);
    }

    public function hookDisplayBackOfficeHeader(): string
    {
        $employee = $this->context->employee;
        if (!Connection::current() || !$employee || !$employee->id || !Wisp\Embed\Rights::maySee((int) $employee->id_profile)) {
            return '';
        }
        return Site::staffScripts($this->_path, $this->context);
    }
}
