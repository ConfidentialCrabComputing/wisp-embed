<?php

/** Finishes the example shop of PrestaShop: e-mails go to the local mailbox, and one employee has fewer rights. Runs once. */
require '/var/www/html/config/config.inc.php';

if (Configuration::get('WISP_EXAMPLE')) {
    return;
}
foreach (['PS_MAIL_METHOD' => 2, 'PS_MAIL_SERVER' => 'mailbox', 'PS_MAIL_SMTP_PORT' => 1025, 'PS_MAIL_SMTP_ENCRYPTION' => 'off', 'PS_SHOP_NAME' => 'Atelier Garance', 'WISP_EXAMPLE' => 1] as $name => $value) {
    Configuration::updateValue($name, $value);
}
/** The French tax of 20%, which the automatic installation leaves out. */
$tax = new Tax();
$tax->rate = 20;
$tax->active = true;
$group = new TaxRulesGroup();
$group->name = 'TVA 20%';
$group->active = true;
foreach (Language::getIDs(false) as $languageID) {
    $tax->name[$languageID] = 'TVA 20%';
}
$tax->add();
$group->add();
$rule = new TaxRule();
$rule->id_tax_rules_group = $group->id;
$rule->id_country = (int) Configuration::get('PS_COUNTRY_DEFAULT');
$rule->id_tax = $tax->id;
$rule->id_state = $rule->zipcode_from = $rule->zipcode_to = $rule->behavior = 0;
$rule->description = '';
$rule->add();
foreach (['product', 'product_shop'] as $table) {
    Db::getInstance()->execute('UPDATE ' . _DB_PREFIX_ . "$table SET id_tax_rules_group = " . (int) $group->id);
}

$profileID = (int) Db::getInstance()->getValue('SELECT id_profile FROM ' . _DB_PREFIX_ . "profile_lang WHERE name = 'Logistician'");
$employee = new Employee();
$employee->firstname = 'Sam';
$employee->lastname = 'Vidal';
$employee->email = 'manager@shop.example';
$employee->passwd = password_hash('manager-local-1', PASSWORD_BCRYPT);
$employee->id_profile = $profileID;
$employee->id_lang = (int) Configuration::get('PS_LANG_DEFAULT');
$employee->default_tab = (int) Tab::getIdFromClassName('AdminDashboard');
$employee->active = true;
$employee->add();
