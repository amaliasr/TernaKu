<?php
/** Run once per minute from hosting cron. No web-accessible worker endpoint. */
if(PHP_SAPI!=='cli') exit;
require __DIR__.'/env.php';
require dirname(__DIR__).'/application/libraries/FarmService.php';
$options=getopt('',['limit:','announce-telur-baru']); $limit=max(1,min(100,(int)($options['limit']??50)));
try {
    $farm=new FarmService();
    if(array_key_exists('announce-telur-baru',$options)) {
        echo 'Pemberitahuan baru yang dibuat: '.$farm->announcePooledEggSales().".\n";
        exit(0); // The regular worker delivers the committed outbox.
    }
    $reminders=$farm->runDailyReminders();
    if(!PushService::ready() && !in_array(true,NativePushTransport::status(),true)) throw new RuntimeException('No push provider configured.');
    $result=(new PushService($farm->database()))->drain($limit,50);
    $status=['last_run'=>date('c'),'ok'=>true,'counts'=>$result,'reminders_created'=>$reminders];
    file_put_contents(dirname(__DIR__).'/application/logs/push-worker-status.json',json_encode($status,JSON_THROW_ON_ERROR),LOCK_EX);
    echo $status['last_run'].' '.json_encode($result,JSON_THROW_ON_ERROR)."\n";
} catch(Throwable $e) {
    @file_put_contents(dirname(__DIR__).'/application/logs/push-worker-status.json',json_encode(['last_run'=>date('c'),'ok'=>false]),LOCK_EX);
    fwrite(STDERR,"Push worker failed. Check private server configuration/database and try again.\n"); exit(1);
}
