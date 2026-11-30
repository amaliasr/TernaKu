<?php
// Included by the disposable push suite. Child processes exercise the same MySQL lock as two workers.
if(PHP_SAPI!=='cli' || getenv('ALLOW_TEST_RESET')!=='1' || !str_ends_with(getenv('DB_NAME')?:'','_test')) exit(1);
if(($argv[1]??'')==='run-reminder') {
    require dirname(__DIR__).'/scripts/env.php';
    require dirname(__DIR__).'/application/libraries/FarmService.php';
    echo (new FarmService())->runDailyReminders(new DateTimeImmutable($argv[2]));
    exit;
}
if(!isset($farm,$db,$android,$keys,$subscription)) exit(1);

$addUser=$db->prepare('INSERT INTO users(id,name,email,role,password_hash,active,deleted_at) VALUES(?,?,?,?,?,1,?)');
foreach([['push_deputy','admin',null],['push_review','employee',null],['push_denied','admin',null],['push_deleted','employee','2026-01-31 12:00:00']] as [$id,$role,$deleted]) {
    $addUser->execute([$id,$id,$id.'@test.local',$role,'unused',$deleted]);
}
$db->exec("UPDATE users SET is_superadmin=1 WHERE id='push_admin'");
$addRegistration=$db->prepare("INSERT INTO records(id,kind,user_id,occurred_at,data) VALUES(?,'registration',?,NOW(),?)");
foreach(['push_review'=>'pending','push_denied'=>'rejected','push_other'=>'approved'] as $id=>$status) {
    $addRegistration->execute(['reg_'.$id,$id,json_encode(['id'=>'reg_'.$id,'user_id'=>$id,'status'=>$status],JSON_THROW_ON_ERROR)]);
}
$eligible=['push_admin','push_deputy','push_employee','push_other'];
$deliveries=[];
$push=new PushService($db,function($device,$payload) use (&$deliveries) {
    $deliveries[]=['platform'=>$device['platform']??'web','payload'=>$payload];
    return ['success'=>true,'expired'=>false,'status'=>201];
},$keys);
$employeeToken=$farm->login(['email'=>'push_employee@test.local','password'=>'TestPasswordForPush42'],'reminder-tests')['token'];
$push->subscribe('push_admin',$tokens['push_admin'],array_replace($subscription,['endpoint'=>$subscription['endpoint'].'-admin']));
$push->subscribe('push_employee',$employeeToken,$subscription);
$push->subscribeNative('push_employee',$employeeToken,$android);
$farm->authenticate($employeeToken);
$cursor=$farm->bootstrap(true)['price_cursor'];
$changed=fn()=>(int)$db->query('SELECT version FROM command_mutex WHERE id=1')->fetchColumn();
$previousVersion=$changed();
$oldPrices=countPush('price');
$eventRecipients=function(string $event) use($db):array {
    $q=$db->prepare("SELECT user_id FROM records WHERE kind='notification' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_id'))=? ORDER BY user_id");
    $q->execute([$event]); return $q->fetchAll(PDO::FETCH_COLUMN);
};
$fresh=new FarmService($db);
$wib=new DateTimeZone('Asia/Jakarta');
$utc=new DateTimeZone('UTC');
$day=new DateTimeImmutable('tomorrow',$wib);
$priceTime=$day->setTime(7,0)->setTimezone($utc);
$salesTime=$day->setTime(8,0)->setTimezone($utc);
$date=$day->format('Y-m-d');
$priceEvent='reminder_price_'.$date;
$salesEvent='reminder_sales_'.$date;
$release='release_telur_baru_20261129';

checkPush($fresh->runDailyReminders($priceTime->modify('-1 second'))===0 && $changed()===$previousVersion,'06:59:59 WIB has no reminder or state change');
// Force the last stage of publishing to fail. No recipient should see half a broadcast.
$db->exec("CREATE TRIGGER reminder_test_fail BEFORE INSERT ON records FOR EACH ROW BEGIN IF NEW.kind='push_job' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Test outbox failure'; END IF; END");
try {
    $failed=false;
    try { $fresh->runDailyReminders($priceTime); } catch(PDOException $error) { $failed=$error->getCode()==='45000'; }
    checkPush($failed && $eventRecipients($priceEvent)===[] && $changed()===$previousVersion,'inbox rows and revision are rolled back if queuing a reminder fails');
} finally { $db->exec('DROP TRIGGER reminder_test_fail'); }

$workers=[];
for($i=0;$i<2;$i++) {
    $process=proc_open([PHP_BINARY,__FILE__,'run-reminder',$priceTime->format('c')],[0=>['pipe','r'],1=>['pipe','w'],2=>['pipe','w']],$pipes);
    if(!is_resource($process)) throw new RuntimeException('Could not start reminder test process');
    fclose($pipes[0]); $workers[]=[$process,$pipes];
}
$counts=[];
foreach($workers as [$process,$pipes]) {
    $out=stream_get_contents($pipes[1]); fclose($pipes[1]);
    $err=stream_get_contents($pipes[2]); fclose($pipes[2]);
    if(proc_close($process)!==0 || !ctype_digit($out)) throw new RuntimeException('Reminder worker failed: '.$err);
    $counts[]=(int)$out;
}
sort($counts);
checkPush($counts===[0,2] && $eventRecipients($priceEvent)===['push_admin','push_deputy'] && $changed()===$previousVersion+1,'two workers at 07:00 WIB publish price reminders exactly once to approved admins including superadmin');
checkPush($fresh->runDailyReminders($salesTime->modify('-1 second'))===0 && $changed()===$previousVersion+1,'late ticks in the same hour leave revision and notices alone');
checkPush($fresh->runDailyReminders($salesTime)===2 && $eventRecipients($salesEvent)===['push_employee','push_other'],'08:00 WIB gives each active approved employee an inbox reminder including employees without push');
checkPush($fresh->runDailyReminders($day->setTime(9,0))===0 && $fresh->runDailyReminders($day->modify('+1 day'))===0,'09:00 and midnight WIB do not deliver old morning reminders');

$employeeDelta=$farm->syncPrices($cursor);
checkPush(count($employeeDelta['notifications'])===1 && $employeeDelta['notifications'][0]['event_id']===$salesEvent && $employeeDelta['prices']===[],'the employee price poll returns just their new reminder without changing prices');
$jobs=$db->query("SELECT data FROM records WHERE kind='push_job'")->fetchAll(PDO::FETCH_COLUMN);
$expires=$day->modify('+1 day')->getTimestamp();
foreach($jobs as $job) { $data=json_decode($job,true,512,JSON_THROW_ON_ERROR); checkPush((int)$data['expires_at']===$expires,'queued morning reminder expires at the next WIB midnight'); }
checkPush($push->drain()['sent']===3,'one admin browser and both employee devices receive their respective morning reminders');
$employeeDevices=[];
foreach($deliveries as $delivered) {
    $message=$delivered['payload'];
    $isAdmin=$message['user_id']==='push_admin';
    checkPush($message['type']==='daily.reminder' && $message['id']===($isAdmin?$priceEvent:$salesEvent)
        && !empty($message['tag']) && !empty($message['binding_id']) && !empty($message['title']) && !empty($message['body']),'web/native payload targets the signed-in binding with a displayable reminder');
    if(!$isAdmin) $employeeDevices[]=$delivered['platform'];
}
sort($employeeDevices);
checkPush($employeeDevices===['android','web'],'both the browser and an existing Android installation receive the employee reminder');
// Use the existing disposable FCM/APNs credentials, with both delivery endpoints mocked.
$transportLog=[];
$transportStack=GuzzleHttp\HandlerStack::create(new GuzzleHttp\Handler\MockHandler([
    new GuzzleHttp\Psr7\Response(200,[],'{"name":"projects/fixture-push/messages/reminder"}'), new GuzzleHttp\Psr7\Response(200),
]));
$transportStack->push(GuzzleHttp\Middleware::history($transportLog));
$testSender=new NativePushTransport(new GuzzleHttp\Client(['handler'=>$transportStack,'http_errors'=>false]));
$employeeMessage=current(array_filter($deliveries,fn($d)=>$d['platform']==='android'))['payload'];
$sendStarted=time();
checkPush($testSender->send($android,$employeeMessage,$expires)['success'] && $testSender->send($ios,$employeeMessage,$expires)['success'],'both providers accept the reminder at their mocked endpoints');
$fcmMessage=json_decode((string)$transportLog[0]['request']->getBody(),true,512,JSON_THROW_ON_ERROR)['message'];
$ttl=$fcmMessage['android']['ttl'];
checkPush(str_ends_with($ttl,'s') && (int)$ttl>=$expires-time() && (int)$ttl<=$expires-$sendStarted
    && $fcmMessage['data']['type']==='daily.reminder' && $fcmMessage['android']['priority']==='HIGH'
    && $transportLog[1]['request']->getHeaderLine('apns-expiration')===(string)$expires,'FCM and APNs both expire the reminder at WIB midnight');
checkPush((new FarmService($db))->runDailyReminders($salesTime->modify('+30 minutes'))===0 && $push->drain()['sent']===0,'a fresh worker after successful delivery cannot send a duplicate');
checkPush($fresh->runDailyReminders($day->modify('+1 day')->setTime(8,58))===2 && $eventRecipients('reminder_sales_'.$day->modify('+1 day')->format('Y-m-d'))===['push_employee','push_other'],'an independent daily reminder can be sent later in the scheduled hour on the following WIB date');
$db->exec("UPDATE users SET role='admin' WHERE id='push_employee'");
checkPush($push->drain()['cancelled']===2,'changing role before delivery cancels old employee reminders on both devices');
$db->exec("UPDATE users SET role='employee' WHERE id='push_employee'");

$deliveries=[];
checkPush($fresh->announcePooledEggSales($salesTime)===4 && $eventRecipients($release)===$eligible,'Telur Baru announcement is published to all active approved admins and employees once');
checkPush($push->drain()['sent']===3 && count($deliveries)===3,'release announcement reaches all registered browsers and Android devices');
foreach($deliveries as $delivered) {
    $message=$delivered['payload'];
    checkPush($message['type']==='app.updated' && $message['id']===$release && str_contains($message['body'],'Telur Baru') && str_contains($message['body'],'SKM'),'release push identifies the pooled good eggs and has its own event');
}
$afterRelease=$changed();
checkPush((new FarmService($db))->announcePooledEggSales($day->modify('+2 days'))===0 && $changed()===$afterRelease && $push->drain()['sent']===0 && $eventRecipients($release)===$eligible,'redeploying does not resend or republish the one-time update');
checkPush(countPush('price')===$oldPrices,'sending reminders and the update never creates a price revision');
