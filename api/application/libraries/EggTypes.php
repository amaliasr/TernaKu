<?php
require_once __DIR__.'/NotificationText.php';
/** Harvest keeps its source type. The warehouse uses SKM as the Telur Baru wire key. */
final class EggTypes {
    public const ACTIVE = ['skm','skm_new','cracked'];
    public const STOCK_CHECK_VERSION = 3;
    public const WAREHOUSE = ['skm','cracked'];
    public const ALL = ['skm','skm_new','cracked','good'];
    public const PRICE_FIELDS = ['skm'=>'good_price','skm_new'=>'good_price','cracked'=>'cracked_price','good'=>'good_price'];
    public const WAREHOUSE_LABELS = ['skm'=>'Telur Baru','cracked'=>'Telur Bentes'];
    public static function emptyInventory(): array { return array_fill_keys(self::ALL,['eggs'=>0,'kg'=>0.0,'trays'=>0]); }
    public static function warehouseCategory(string $category): string {
        return in_array($category,['good','skm_new'],true) ? 'skm' : $category;
    }
    public static function priceMessage(array $price): string {
        return NotificationText::price($price,'Petugas')['message'];
    }
    public static function normalizeCommand(string $action,array $payload): array {
        if(in_array($action,['production.create','pickup.create','sale.create'],true)) {
            $aliases=$action==='production.create' ? ['good'] : ['good','skm_new'];
            if(in_array($payload['category']??null,$aliases,true)) $payload['category']='skm';
            if(isset($payload['items']) && is_array($payload['items'])) foreach($payload['items'] as &$item) {
                if(is_array($item) && in_array($item['category']??null,$aliases,true)) $item['category']='skm';
            }
            unset($item);
        }
        return $payload;
    }
}
