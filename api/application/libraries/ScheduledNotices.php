<?php
/** Daily WIB reminders and the explicitly published Telur Baru release notice. */
trait ScheduledNotices {
    public function runDailyReminders(?DateTimeImmutable $at=null): int {
        $now=($at ?? new DateTimeImmutable())->setTimezone(new DateTimeZone('Asia/Jakarta'));
        $day=$now->format('Y-m-d');
        $expiresAt=$now->modify('tomorrow')->setTime(0,0)->getTimestamp();
        switch($now->format('H')) {
            case '07':
                return $this->publishScheduledNotice(
                    'reminder_price_'.$day,'daily.reminder','admin','Waktunya memperbarui harga telur',
                    'Buka menu Harga, periksa harga Telur Baru dan Telur Bentes, lalu simpan harga hari ini.',
                    '/#prices',$now,$expiresAt
                );
            case '08':
                return $this->publishScheduledNotice(
                    'reminder_sales_'.$day,'daily.reminder','employee','Yuk, catat penjualan dan cek stok',
                    'Catat penjualan telur hari ini di menu Jual. Buka Gudang untuk mencatat telur yang masuk dan memeriksa stok.',
                    '/#employee-sales',$now,$expiresAt
                );
            default:
                return 0;
        }
    }

    public function announcePooledEggSales(?DateTimeImmutable $at=null): int {
        $now=($at ?? new DateTimeImmutable())->setTimezone(new DateTimeZone('Asia/Jakarta'));
        return $this->publishScheduledNotice(
            'release_telur_baru_20261129','app.updated',null,'TernaKu diperbarui: penjualan Telur Baru',
            'Di gudang dan saat menjual, SKM dan SKM Baru sekarang digabung menjadi Telur Baru. Saat panen, tetap catat SKM, SKM Baru, dan Bentes secara terpisah.',
            '/',$now
        );
    }

    private function publishScheduledNotice(string $eventId,string $type,?string $role,string $title,
        string $message,string $url,DateTimeImmutable $now,?int $expiresAt=null): int {
        // Most worker ticks never need to lock the farm. Recheck inside the lock
        // to keep simultaneous workers, retries, and the live sync cursor consistent.
        $exists="SELECT 1 FROM records WHERE id=? AND kind='notification_dispatch'";
        if($this->query($exists,[$eventId])->fetchColumn()) return 0;
        $this->db->beginTransaction();
        try {
            if($this->query('SELECT version FROM command_mutex WHERE id=1 FOR UPDATE')->fetchColumn()===false)
                throw new RuntimeException('Mutex transaksi notifikasi belum tersedia.');
            if($this->query($exists,[$eventId])->fetchColumn()) {
                $this->db->commit();
                return 0;
            }
            $push=new PushService($this->db);
            $recipients=$push->activeRecipients($role);
            $sentAt=$now->format('c');
            $this->insert('notification_dispatch',['id'=>$eventId,'type'=>$type,'created_at'=>$sentAt,'recipients'=>count($recipients)]);
            $notice=['event_id'=>$eventId,'type'=>$type,'title'=>$title,'message'=>$message,'created_at'=>$sentAt,'read'=>false,'url'=>$url];
            foreach($recipients as $userId) $this->insert('notification',$notice+['user_id'=>$userId]);
            $payload=['type'=>$type,'id'=>$eventId,'tag'=>$eventId,'title'=>$title,'body'=>$message,'url'=>$url];
            if($role!==null) $payload['recipient_role']=$role;
            $push->broadcast($payload,$recipients,$expiresAt);
            $this->query('UPDATE command_mutex SET version=version+1 WHERE id=1');
            $this->db->commit();
            return count($recipients);
        } catch(Throwable $error) {
            if($this->db->inTransaction()) $this->db->rollBack();
            throw $error;
        }
    }
}
