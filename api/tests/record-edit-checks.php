<?php
// Included only by integration.php after its dedicated test-database guard.
resetTestDatabase();
$editTokens=[];
$editPassword=password_hash('RecordEditFixture42',PASSWORD_DEFAULT);
foreach(['edit_admin'=>'admin','edit_employee'=>'employee','edit_other'=>'employee'] as $id=>$role) {
    $name=['edit_admin'=>'Admin Edit','edit_employee'=>'Dina Peternak','edit_other'=>'Putu Gudang'][$id];
    $db->prepare('INSERT INTO users(id,name,email,username,password_hash,role) VALUES(?,?,?,?,?,?)')->execute([$id,$name,$id.'@test.local',$id,$editPassword,$role]);
    $editTokens[$id]=bin2hex(random_bytes(32));
    $db->prepare('INSERT INTO tokens(token_hash,user_id,expires_at) VALUES(?,?,DATE_ADD(NOW(),INTERVAL 30 DAY))')->execute([hash('sha256',$editTokens[$id]),$id]);
}
$editAdmin=$editTokens['edit_admin'];
$editEmployee=$editTokens['edit_employee'];
$editOther=$editTokens['edit_other'];
$today=date('Y-m-d');
$yesterday=date('Y-m-d',strtotime('-1 day'));
$twoDaysAgo=date('Y-m-d',strtotime('-2 days'));
$tomorrow=date('Y-m-d',strtotime('+1 day'));

$state=cmd('production.create',['date'=>$today,'items'=>[
    ['category'=>'skm','eggs'=>100,'kg'=>10,'trays'=>3],
    ['category'=>'skm_new','eggs'=>50,'kg'=>5,'trays'=>1],
],'photo'=>$profilePhoto,'notes'=>'Panen gabungan'],$editEmployee);
$harvest=first($state,'productions',fn($r)=>$r['category']==='skm');
$sibling=first($state,'productions',fn($r)=>$r['category']==='skm_new');
$changes=['entity'=>'production','id'=>$harvest['id'],'reason'=>'Timbang ulang sebelum laporan','expected_edited_at'=>null,
    'changes'=>['date'=>$twoDaysAgo,'eggs'=>90,'kg'=>9]];
$editRequest=['action'=>'record.edit','payload'=>$changes,'request_id'=>'edit-verify-harvest'];
req('/commands',$editRequest,$editOther,'POST',403);
cmd('record.edit',array_replace($changes,['changes'=>['date'=>$tomorrow]]),$editEmployee,422);
$state=req('/commands',$editRequest,$editEmployee);
$firstEdit=first($state,'productions',fn($r)=>$r['id']===$harvest['id']);
check($firstEdit['edit_history'][0]['before']['date']===$today && $firstEdit['edit_history'][0]['after']['eggs']===90
    && $firstEdit['edited_by']==='edit_employee' && $firstEdit['photo']===$profilePhoto
    && $state['inventory']['skm']['eggs']===140, 'employee harvest edit retains evidence and corrects pooled warehouse stock');
check(first($state,'productions',fn($r)=>$r['id']===$sibling['id'])['date']===$twoDaysAgo
    && count(array_filter($state['stock_movements'],fn($r)=>$r['date']===$twoDaysAgo))===3,
    'retiming a grouped harvest moves related production rows and warehouse journal dates');
$sqlDate=$db->prepare('SELECT occurred_at FROM records WHERE id=?');
$sqlDate->execute([$harvest['id']]);
check($sqlDate->fetchColumn()===$twoDaysAgo.' 00:00:00','the edited business date moves the persisted index used for date lookups');
$replay=req('/commands',$editRequest,$editEmployee);
check(count(first($replay,'productions',fn($r)=>$r['id']===$harvest['id'])['edit_history'])===1
    && $replay['inventory']===$state['inventory'],'retrying an edit cannot repeat the stock or history write');
$latestEditNotice=first($state,'notifications',fn($r)=>($r['activity']??'')==='record.edit');
$editNoticeCount=$db->prepare("SELECT COUNT(*) FROM records WHERE kind='notification' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.event_id'))=?");
$editNoticeCount->execute([$latestEditNotice['event_id']]);
$unchanged=cmd('record.edit',array_replace($changes,['expected_edited_at'=>$firstEdit['edited_at']]),$editEmployee);
check($latestEditNotice['title']==='Catatan panen diedit' && str_starts_with($latestEditNotice['message'],'Dina memperbarui catatan panen.')
    && !str_contains($latestEditNotice['message'],$changes['reason']) && (int)$editNoticeCount->fetchColumn()===3
    && count(array_filter($unchanged['notifications'],fn($n)=>($n['activity']??'')==='record.edit'))===1,
    'a grouped harvest edit creates one safe notice per active account and rejected, repeated or unchanged commands create no notices');

$second=cmd('record.edit',array_replace($changes,['expected_edited_at'=>$firstEdit['edited_at'],'changes'=>['notes'=>'Audit nama pic']]),$editAdmin);
$secondEdit=first($second,'productions',fn($r)=>$r['id']===$harvest['id']);
check(count($secondEdit['edit_history'])===2 && $secondEdit['edited_at']!==$firstEdit['edited_at']
    && $secondEdit['edit_history'][1]['editor_name']==='Admin Edit','admin edit appends history with a distinct timestamp');
cmd('record.edit',array_replace($changes,['expected_edited_at'=>$firstEdit['edited_at'],'changes'=>['notes'=>'Jangan timpa versi terbaru']]),$editEmployee,409);
$receipt=first($state,'stock_movements',fn($r)=>$r['kind']==='production' && $r['reference_id']===$harvest['id']);
$receiptEdit=['entity'=>'stock_movement','id'=>$receipt['id'],'reason'=>'Memperbaiki waktu masuk gudang','changes'=>['date'=>$yesterday.'T08:30:00']];
cmd('record.edit',array_replace($receiptEdit,['changes'=>['date'=>date('Y-m-d',strtotime('-3 days'))]]),$editEmployee,422);
$state=cmd('record.edit',$receiptEdit,$editEmployee);
check(first($state,'productions',fn($r)=>$r['id']===$harvest['id'])['stocked_at']===$yesterday.'T08:30:00+07:00'
    && first($state,'stock_movements',fn($r)=>$r['kind']==='correction')['date']===$yesterday.'T08:30:00+07:00'
    && $state['inventory']['skm']['eggs']===140,'retiming warehouse receipt updates source receipt time and correction journal without moving stock');

cmd('price.create',['effective_at'=>$yesterday,'good_price'=>22000,'cracked_price'=>10000],$editAdmin);
$state=cmd('sale.create',['date'=>$today,'customer'=>'Pelanggan awal','stock_source'=>'warehouse','payment_method'=>'cash','paid'=>10000,
    'items'=>[['category'=>'skm','eggs'=>20,'kg'=>2,'trays'=>1]],'photo'=>$profilePhoto],$editEmployee);
$sale=first($state,'sales',fn($r)=>$r['customer']==='Pelanggan awal');
cmd('price.create',['effective_at'=>$today,'good_price'=>29000,'cracked_price'=>10000],$editAdmin);
$editSale=['entity'=>'sale','id'=>$sale['id'],'reason'=>'Butir terjual dihitung ulang','expected_edited_at'=>null,
    'changes'=>['date'=>$yesterday,'customer'=>'Pelanggan benar','items'=>[['id'=>$sale['items'][0]['id'],'eggs'=>null,'kg'=>1.5,'trays'=>1]]]];
cmd('record.edit',$editSale,$editOther,403);
$state=cmd('record.edit',$editSale,$editEmployee);
$editedSale=first($state,'sales',fn($r)=>$r['id']===$sale['id']);
check($editedSale['payment_status']==='partial' && $editedSale['payments']===$sale['payments']
    && $editedSale['items'][0]['unit_price']===22000 && $editedSale['items'][0]['eggs_estimated']
    && $editedSale['total']===33000 && $editedSale['balance']===23000 && $state['inventory']['skm']['eggs']===125,
    'owner can edit historically default-locked sale with estimated eggs while retaining price and payments');
check(first($state,'stock_movements',fn($r)=>$r['kind']==='sale')['date']===$yesterday
    && $editedSale['edit_history'][0]['before']['customer']==='Pelanggan awal','sale edit dates and change history persist');
cmd('record.lock',['entity'=>'sale','id'=>$sale['id'],'locked'=>true],$editAdmin);
$editSale=array_replace($editSale,['expected_edited_at'=>$editedSale['edited_at'],'changes'=>['phone'=>'081234567']]);
cmd('record.edit',$editSale,$editEmployee,403);
$pending=cmd('correction.request',array_diff_key($editSale,['expected_edited_at'=>true]),$editEmployee);
cmd('correction.review',['id'=>$pending['corrections'][0]['id'],'approved'=>true],$editAdmin);
check(first(scState($editEmployee),'sales',fn($r)=>$r['id']===$sale['id'])['phone']==='081234567','explicit lock requires admin approval while retaining correction workflow');

$state=cmd('pickup.create',['date'=>$yesterday,'category'=>'skm','eggs'=>20,'kg'=>2,'trays'=>1],$editEmployee);
$pickup=first($state,'pickups',fn($r)=>$r['category']==='skm');
$state=cmd('pickup.return',['id'=>$pickup['id'],'eggs'=>10,'kg'=>1,'trays'=>0],$editEmployee);
$move=first($state,'stock_movements',fn($r)=>$r['kind']==='return');
$editReturn=['entity'=>'stock_movement','id'=>$move['id'],'reason'=>'Periksa catatan telur kembali','changes'=>['eggs'=>12,'kg'=>1.2,'date'=>$yesterday]];
cmd('record.edit',array_replace($editReturn,['changes'=>['date'=>$twoDaysAgo]]),$editEmployee,422);
cmd('record.edit',array_replace($editReturn,['changes'=>['eggs'=>40,'kg'=>4]]),$editEmployee,422);
$state=cmd('record.edit',$editReturn,$editEmployee);
check(first($state,'pickups',fn($r)=>$r['id']===$pickup['id'])['returned_eggs']===12
    && first($state,'stock_movements',fn($r)=>$r['id']===$move['id'])['edit_history'][0]['before']['eggs']===10
    && $state['inventory']['skm']['eggs']===117,'editable return validates carried stock and corrects net warehouse and pickup balances');

$start=$state['inventory']['skm'];
$end=array_replace($start,['eggs'=>$start['eggs']+10,'kg'=>$start['kg']+1]);
$state=cmd('stock.reconcile',['warehouse_pool'=>true,'method'=>'add','reason'=>'Menambah telur terhitung','items'=>[['category'=>'skm','expected'=>$start,'physical'=>$end]]],$editAdmin);
$move=first($state,'stock_movements',fn($r)=>$r['kind']==='reconcile');
$adjust=['entity'=>'stock_movement','id'=>$move['id'],'reason'=>'Cek ulang tambahan telur','changes'=>['eggs'=>8,'kg'=>0.8,'date'=>$yesterday]];
cmd('record.edit',$adjust,$editEmployee,403);
$state=cmd('record.edit',$adjust,$editAdmin);
$editedMove=first($state,'stock_movements',fn($r)=>$r['id']===$move['id']);
check($state['inventory']['skm']['eggs']===125 && $editedMove['physical']['eggs']===125
    && $editedMove['expected']===$move['expected'] && $editedMove['edit_history'][0]['before']['physical']===$move['physical'],
    'admin reconciliation edit applies its signed delta and preserves previous physical count evidence');

$legacySale=$sale;
$legacySale['id']='edit_legacy_free';
$legacySale['customer']='';
$legacySale['items'][0]=array_replace($legacySale['items'][0],['category'=>'cracked','unit_price'=>0,'is_free'=>true,'total'=>0]);
$legacySale=array_replace($legacySale,['total'=>0,'paid'=>0,'balance'=>0,'payments'=>[],'payment_status'=>'paid']);
$db->prepare("INSERT INTO records(id,kind,user_id,occurred_at,data) VALUES(?,'sale',?,?,?)")
    ->execute([$legacySale['id'],$legacySale['user_id'],$today.' 00:00:00',json_encode($legacySale,JSON_THROW_ON_ERROR)]);
$state=cmd('record.edit',['entity'=>'sale','id'=>$legacySale['id'],'reason'=>'Perbaiki tanggal nota lama','changes'=>['date'=>$yesterday]],$editEmployee);
$retimed=first($state,'sales',fn($r)=>$r['id']===$legacySale['id']);
check($retimed['date']===$yesterday && $retimed['customer']==='' && $retimed['items'][0]['unit_price']===0,
    'legacy free sale can be retimed while new or changed customer names remain required');
