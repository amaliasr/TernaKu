<?php

/** Edits use the same mutex and stock checks as the original transactions. */
trait RecordEdits {
    private function guardEditVersion(array $record, array $p): void {
        if (array_key_exists('expected_edited_at',$p) && $p['expected_edited_at']!==($record['edited_at']??null)) {
            throw new ApiProblem('Data sudah berubah. Buka kembali sebelum menyimpan edit.',409);
        }
    }

    private function assertRecordEditable(string $entity, array $record): void {
        if ($this->actor['role']==='admin') return;
        $locked=$record['edit_locked']??($entity!=='sale' && !empty($record['locked']));
        // Existing sales were locked by default. Honor explicit locks made before the new field.
        if ($entity==='sale' && !array_key_exists('edit_locked',$record) && !empty($record['locked'])) {
            $locked=(bool)$this->query("SELECT 1 FROM records WHERE kind='activity'
                AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.action'))='record.lock'
                AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.after.id'))=? LIMIT 1",[$record['id']])->fetchColumn();
        }
        if ($locked) throw new ApiProblem('Data dikunci atasan. Ajukan koreksi agar dapat ditinjau.',403);
    }

    private function editRecord(array $p): void {
        if (array_diff(array_keys($p),['entity','id','reason','changes','expected_edited_at'])) throw new ApiProblem('Kolom perubahan tidak didukung.');
        if (!is_array($p['changes']??null) || !$p['changes']) throw new ApiProblem('Isi perubahan terlebih dahulu.');
        $entity=$this->enum($p,'entity',['production','sale','pickup','stock_movement']);
        $id=$this->text($p,'id',40,true);
        $reason=$this->reason($p);
        if ($entity==='stock_movement') {
            $record=$this->record($entity,$id,true);
            $this->owned($record);
            $this->guardEditVersion($record,$p);
            $this->editStockMovement($record,$p['changes'],$reason);
            return;
        }
        $this->applyCorrection($entity,$id,$reason,$p['changes'],false,$p);
    }

    private function persistRecordEdit(string $kind, array $before, array $after, string $reason, string $action): ?string {
        $old=[]; $new=[];
        foreach ($after as $field=>$value) {
            $previous=$before[$field]??null;
            if ($value===$previous || ((is_int($value)||is_float($value)||is_array($value)) && $this->json($value)===$this->json($previous))) continue;
            $old[$field]=$previous;
            $new[$field]=$value;
        }
        if (!$new) return null;
        $after['edited_at']=$this->now();
        $after['edited_by']=$this->actor['id'];
        $after['edit_history'][]=[
            'edited_at'=>$after['edited_at'],'edited_by'=>$after['edited_by'],'editor_name'=>$this->actor['name'],
            'reason'=>$reason,'before'=>$old,'after'=>$new,
        ];
        if (($before['date']??null)!==($after['date']??null)) {
            $zone=new DateTimeZone('Asia/Jakarta');
            $occurred=(new DateTimeImmutable($after['date'],$zone))->setTimezone($zone)->format('Y-m-d H:i:s');
            $this->query('UPDATE records SET occurred_at=?,data=? WHERE kind=? AND id=?',
                [$occurred,$this->json($after),$kind,$after['id']]);
        } else {
            $this->save($kind,$after);
        }
        unset($before['edit_history'],$after['edit_history'],$before['photo'],$after['photo']);
        $this->audit($action,$reason,$before,$after);
        return $after['edited_at'];
    }

    private function alignHarvestGroup(array $record, array $changes, string $reason): void {
        $groupFields=array_intersect_key($changes,array_flip(['date','barn_id']));
        $groupFields=array_filter($groupFields,fn($key)=>$groupFields[$key]!==($record[$key]??null),ARRAY_FILTER_USE_KEY);
        if (!$groupFields || empty($record['harvest_id'])) return;
        $rows=$this->query("SELECT data FROM records WHERE kind='production' AND user_id=? AND id<>?
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.harvest_id'))=? FOR UPDATE",[$record['user_id'],$record['id'],$record['harvest_id']]);
        foreach ($rows->fetchAll(PDO::FETCH_COLUMN) as $data) {
            $before=json_decode($data,true,512,JSON_THROW_ON_ERROR);
            $this->assertRecordEditable('production',$before);
            $after=array_replace($before,$groupFields);
            $this->alignStockMovements('production',$before,$after,$reason);
            $this->persistRecordEdit('production',$before,$after,$reason,'correction.apply');
        }
    }

    /** Update dates tied to the source while preserving separate receipt and return dates. */
    private function alignStockMovements(string $entity, array $record, array $updated, string $reason): string {
        $date=$updated['date'];
        $changed=$date!==$record['date'];
        if (!$changed && $entity!=='production') return $date;
        if ($entity==='sale' && ($record['stock_source']??'pickup')!=='warehouse') return $date;
        $rows=$this->query("SELECT data FROM records WHERE kind='stock_movement' AND user_id=?
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.reference_id'))=?
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.kind')) IN (?, 'correction', ?) ORDER BY sequence FOR UPDATE",
            [$record['user_id'],$record['id'],$entity,$entity==='pickup'?'return':$entity]);
        foreach ($rows->fetchAll(PDO::FETCH_COLUMN) as $data) {
            $move=json_decode($data,true,512,JSON_THROW_ON_ERROR);
            if ($move['kind']==='return') {
                $this->requireWarehouseDate($move['date'],$updated['date'],'Tanggal pengambilan tidak boleh setelah pengembalian telur.');
                continue;
            }
            if ($move['date']!==$record['date'] || !empty($move['receipt_date_edited'])) {
                if ($move['kind']===$entity) {
                    $date=$move['date'];
                    if ($entity==='production' && $changed) {
                        $this->requireWarehouseDate($date,$updated['date'],'Tanggal panen tidak boleh setelah tanggal telur masuk gudang.');
                    }
                }
                continue;
            }
            if (!$changed) continue;
            $after=array_replace($move,['date'=>$updated['date']]);
            $this->persistRecordEdit('stock_movement',$move,$after,$reason,'record.edit');
        }
        return $date;
    }

    private function editStockMovement(array $record, array $changes, string $reason): void {
        $kind=$record['kind'];
        if (!in_array($kind,['production','return','reconcile'],true)) {
            throw new ApiProblem('Buka transaksi asal untuk mengedit pergerakan ini.');
        }
        $allowed=['date','notes'];
        if ($kind!=='production') array_push($allowed,'eggs','kg','trays');
        if (array_diff(array_keys($changes),$allowed)) throw new ApiProblem('Kolom perubahan gudang tidak didukung.');
        $updated=$record;
        if (array_key_exists('date',$changes)) $updated['date']=$this->date($changes);
        if (array_key_exists('notes',$changes)) $updated['notes']=$this->text($changes,'notes');
        if ($kind==='production') {
            $source=$this->record('production',$record['reference_id'],true);
            $this->assertRecordEditable('production',$source);
            if ($updated['date']!==$record['date']) {
                $this->requireWarehouseDate($updated['date'],$source['date'],'Tanggal masuk gudang tidak boleh sebelum tanggal panen.');
                $updated['receipt_date_edited']=true;
                $this->persistRecordEdit('production',$source,array_replace($source,['stocked_at'=>$updated['date']]),$reason,'record.edit');
                $this->alignWarehouseReceiptCorrections($record,$updated['date'],$reason);
            }
        } elseif ($kind==='return') {
            $this->editWarehouseReturn($record,$updated,$changes);
        } else {
            $this->admin();
            $this->editWarehouseAdjustment($record,$updated,$changes);
        }
        $editedAt=$this->persistRecordEdit('stock_movement',$record,$updated,$reason,'record.edit');
        if ($editedAt!==null) $this->notifyFarmActivity('record.edit',['entity'=>'stock_movement','date'=>$updated['date']],$editedAt);
    }

    private function requireWarehouseDate(string $date, string $sourceDate, string $message): void {
        if (substr($date,0,10)<substr($sourceDate,0,10)) throw new ApiProblem($message);
    }

    private function alignWarehouseReceiptCorrections(array $record, string $date, string $reason): void {
        $rows=$this->query("SELECT data FROM records WHERE kind='stock_movement' AND user_id=?
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.reference_id'))=?
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.kind'))='correction'
            AND JSON_UNQUOTE(JSON_EXTRACT(compact_data,'$.date'))=? FOR UPDATE",
            [$record['user_id'],$record['reference_id'],$record['date']]);
        foreach ($rows->fetchAll(PDO::FETCH_COLUMN) as $data) {
            $before=json_decode($data,true,512,JSON_THROW_ON_ERROR);
            $this->persistRecordEdit('stock_movement',$before,array_replace($before,['date'=>$date]),$reason,'record.edit');
        }
    }

    private function editWarehouseReturn(array $record, array &$updated, array $changes): void {
        $pickup=$this->record('pickup',$record['reference_id'],true);
        $this->assertRecordEditable('pickup',$pickup);
        if ($updated['date']!==$record['date']) {
            $this->requireWarehouseDate($updated['date'],$pickup['date'],'Tanggal pengembalian tidak boleh sebelum tanggal pengambilan.');
        }
        $updated=array_replace($updated,$this->quantity($changes+$updated));
        $delta=[
            'eggs'=>(int)($updated['eggs']-$record['eggs']),
            'kg'=>round($updated['kg']-$record['kg'],3),
            'trays'=>(int)($updated['trays']-$record['trays']),
        ];
        if (!$delta['eggs'] && !$delta['kg'] && !$delta['trays']) return;
        $balance=$this->pickupBalance($pickup);
        $this->checkBalance($delta,$balance);
        foreach ($delta as $field=>$amount) {
            $actual=round($pickup['returned_'.$field]+$amount,3);
            if ($actual<0) throw new ApiProblem('Jumlah pengembalian berubah. Periksa catatan pengambilan.',409);
            $pickup['returned_'.$field]=$field==='kg'?$actual:(int)$actual;
        }
        $this->stock('egg:'.$record['category'],$delta['eggs'],$delta['kg'],$delta['trays']);
        $this->save('pickup',$pickup);
    }

    private function editWarehouseAdjustment(array $record, array &$updated, array $changes): void {
        $delta=['eggs'=>0,'kg'=>0.0,'trays'=>0];
        foreach ($delta as $field=>$_) {
            if (!array_key_exists($field,$changes)) continue;
            if ($field==='trays' && !isset($record['expected']['trays'])) throw new ApiProblem('Catatan ini tidak memiliki hitungan krat.');
            $max=$field==='kg'?999999999999.999:1000000000000;
            $value=$this->number($changes,$field,-$max,$field!=='kg',$max);
            $updated[$field]=$field==='kg'?$value:(int)$value;
            $difference=round($value-$record[$field],3);
            $delta[$field]=$field==='kg'?$difference:(int)$difference;
            $physical=round($record['expected'][$field]+$value,3);
            if ($physical<0) throw new ApiProblem('Stok hasil hitung tidak boleh kurang dari nol.');
            $updated['physical'][$field]=$field==='kg'?$physical:(int)$physical;
        }
        if (!$delta['eggs'] && !$delta['kg'] && !$delta['trays']) return;
        $amounts=[$updated['eggs'],$updated['kg'],$updated['trays']];
        if (($record['method']??'count')==='add' && (min($amounts)<0 || max($amounts)==0)) throw new ApiProblem('Isi jumlah telur yang ditambahkan.');
        if (($record['method']??'count')==='subtract' && (max($amounts)>0 || min($amounts)==0)) throw new ApiProblem('Isi jumlah telur yang dikurangi.');
        if (($updated['physical']['eggs']==0)!==($updated['physical']['kg']==0)) throw new ApiProblem('Jumlah butir dan berat hasil hitung harus sama-sama nol atau tersedia.');
        $this->stock('egg:'.$record['category'],$delta['eggs'],$delta['kg'],$delta['trays'],true);
    }
}
