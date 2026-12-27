<?php

/**
 * A SabreDAV server for the integration tests, with the users `me` and `you`,
 * whose password is `secret`. SabreDAV is what Baïkal and Nextcloud are built on.
 *
 * Run it with `php -S 127.0.0.1:5233 server.php` after `composer install`. It
 * keeps its data in the file that `SABRE_DB` names.
 */

use Sabre\CalDAV;
use Sabre\CardDAV;
use Sabre\DAV;
use Sabre\DAVACL;

require __DIR__ . '/vendor/autoload.php';

// A deprecation notice in the output would break the XML.
ini_set('display_errors', 'stderr');

$pdo = new PDO('sqlite:' . (getenv('SABRE_DB') ?: sys_get_temp_dir() . '/sabre.sqlite'));
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->exec(file_get_contents(__DIR__ . '/schema.sql'));

$principals = new DAVACL\PrincipalBackend\PDO($pdo);
$calendars = new CalDAV\Backend\PDO($pdo);
$addressBooks = new CardDAV\Backend\PDO($pdo);

$server = new DAV\Server([
    new CalDAV\Principal\Collection($principals),
    new CalDAV\CalendarRoot($principals, $calendars),
    new CardDAV\AddressBookRoot($principals, $addressBooks),
]);
$server->setBaseUri('/');

$server->addPlugin(new DAV\Auth\Plugin(new DAV\Auth\Backend\BasicCallBack(
    fn (string $user, string $password): bool => in_array($user, ['me', 'you'], true) && $password === 'secret',
)));
$server->addPlugin(new DAVACL\Plugin());
$server->addPlugin(new CalDAV\Plugin());
$server->addPlugin(new CalDAV\Schedule\Plugin());
$server->addPlugin(new CardDAV\Plugin());
$server->addPlugin(new DAV\Sync\Plugin());
$server->addPlugin(new DAV\Locks\Plugin(new DAV\Locks\Backend\File(
    (getenv('SABRE_DB') ?: sys_get_temp_dir() . '/sabre.sqlite') . '.locks',
)));
$server->start();
