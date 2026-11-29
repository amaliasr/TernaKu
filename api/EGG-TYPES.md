# Jenis telur pada panen, gudang, dan penjualan

| Jenis pada panen | Stok saat masuk gudang | Jenis pada nota | Harga per kg |
| --- | --- | --- | --- |
| Telur SKM (`skm`) | Telur Baru (`skm`) | Telur Baru | `good_price` |
| Telur SKM Baru (`skm_new`) | Telur Baru (`skm`) | Telur Baru | `good_price` |
| Telur Bentes (`cracked`) | Telur Bentes (`cracked`) | Telur Bentes | `cracked_price` |

Karyawan mencatat butir, berat, dan krat per tipe panen. Saat penerimaan otomatis aktif, kedua jenis SKM langsung menambah saldo Telur Baru. Saat penerimaan manual aktif, hasil masih menunggu di daftar panen sampai diterima. Satu tombol dapat menerima dua baris SKM dari panen yang sama melalui `production.receive` dengan `{"ids":["id-skm","id-skm-baru"]}`. Permintaan memakai satu `request_id` sehingga percobaan ulang aman. Bentuk `{"id":"id-panen"}` tetap dapat digunakan. Bentes diterima tersendiri.

API menyajikan satu saldo Telur Baru. Kunci `skm_new` dan `good` pada respons inventaris bernilai nol untuk kompatibilitas bentuk data. Penjualan, pengambilan, retur, koreksi dan pemeriksaan hitung fisik memakai saldo gabungan. Nilai bentes berdiri sendiri dan harganya dapat Rp0.

## Pembaruan dari gudang SKM yang sebelumnya terpisah

Salin API dan frontend versi ini bersama. Pembaruan pada instalasi yang sudah memakai harga bersama tidak memerlukan perintah migrasi SQL. Sejak permintaan baca pertama, saldo gudang menjumlahkan butir, kg, dan krat dari kedua tipe SKM yang sudah berada di gudang. Perintah telur berikutnya mengonsolidasikan baris saldo dalam satu transaksi dengan kunci perintah, mencatat audit `stock.pool`, dan mengosongkan saldo asal. Percobaan ulang membaca saldo yang sudah digabung. Riwayat lama tetap menyimpan tipe asal, termasuk catatan panen, nota, snapshot harga, dan buku mutasi. Mutasi sesudah penggabungan bertanda `warehouse_pool: true`.

## Migrasi historis untuk instalasi sebelum harga bersama

Cadangkan database dan hentikan penulisan dari API lama selama konversi. Pastikan migrasi dasar jenis telur sudah dijalankan sehingga baris `egg:good`, `egg:skm`, `egg:skm_new`, dan `egg:cracked` tersedia. Kemudian jalankan:

```sh
php scripts/migrate-shared-good-price.php --legacy-to-skm
```

Flag wajib karena operasi ini menyatakan seluruh data bagus lama sebagai SKM. Installer biasa tidak menjalankan konversi ini secara otomatis. Untuk instalasi sebelum penambahan SKM/SKM Baru, jalankan `php scripts/migrate-egg-types.php` terlebih dahulu.

Konversi berjalan dalam satu transaksi dengan mutex perintah:

- Saldo `egg:good` ditambahkan ke `egg:skm`, lalu saldo `egg:good` menjadi nol. Berat dijumlahkan dalam gram bulat untuk menjaga ketelitian tiga desimal.
- Kategori bagus lama pada panen, pengambilan, item penjualan dan mutasi stok menjadi `skm`. Pada tahap migrasi historis ini SKM Baru masih mempunyai baris saldo sendiri. API saat ini menggabungkannya ke Telur Baru sebagaimana dijelaskan di atas.
- Hitungan bagus lama pada pemeriksaan gudang/panen dijumlahkan ke SKM. Pemeriksaan selesai mempertahankan status dan tinjauannya. Pemeriksaan pending ditolak dengan alasan sistem agar dihitung ulang.
- Foto, nominal nota, snapshot harga satuan, pembayaran, ID dan tanggal tetap dipertahankan. Dokumen harga, antrean push, hasil retry, serta audit sebelum/sesudah yang sudah ada tidak ditulis ulang.

Migrasi menambahkan penanda `schema_shared_good_v3` dan satu audit ringkas berisi saldo sebelum/sesudah, jumlah dokumen yang diubah per jenis, dan SHA-256 gabungan dokumen asal/hasil. **Tidak ada mutasi stok transfer baru**, karena ledger historis sudah dikategorikan ulang; menambah mutasi transfer lagi akan menghitung perubahan dua kali. Migrasi ulang tidak menambah saldo atau audit. Konflik marker, saldo melebihi kapasitas, atau data JSON rusak membatalkan transaksi.

Aktifkan API serta frontend baru sesudah konversi selesai, lalu tetapkan harga bagus bersama. Periksa saldo gabungan, riwayat penjualan, pengambilan yang belum selesai, dan pemeriksaan yang perlu diulang.

## Harga berlaku

`price.create` menerima `good_price`, `cracked_price`, dan `effective_at`. Harga bagus wajib positif; harga bentes boleh nol. Record baru menyimpan `pricing_mode: "shared_good"` serta alias kompatibilitas `skm_price = skm_new_price = good_price`. Permintaan harga terpisah dari aplikasi lama ditolak dengan petunjuk memperbarui aplikasi.

Sesudah ada record harga bersama yang mulai berlaku, server memakai record harga bersama terbaru yang sudah aktif. Jadwal dengan kebijakan harga lama tidak dapat menimpanya meskipun tanggal jadwal itu lebih akhir. Harga bentes diambil dari record bersama yang sama.

Sebelum harga bersama pertama aktif, server memeriksa record lama terbaru yang sudah berlaku. `good_price` lama dapat dipakai bersama. Bila hanya tarif SKM/SKM Baru tersedia, keduanya harus sama. Tarif yang berbeda membuat penjualan telur bagus ditolak sampai atasan menetapkan satu harga; server tidak memilih salah satunya secara diam-diam. Bentes tetap memakai tarif dari record lama tersebut.

Harga disalin ke item ketika penjualan dibuat. Perubahan kebijakan atau harga berikutnya tidak mengubah harga, total, atau pembayaran nota lama. `expected_price_id` mengikuti record yang benar-benar digunakan oleh kebijakan di atas.

Setiap penyimpanan harga tetap menghasilkan ID dan notifikasi baru, termasuk nominal yang sama. Pesan baru menyebut harga Telur Baru dan Telur Bentes. Setelah harga bersama efektif, worker membatalkan antrean `price.updated` berkebijakan lama yang belum terkirim, dengan alasan `obsolete_pricing_policy`; payload dan teks aslinya tetap disimpan sebagai bukti. Sebelum harga bersama efektif, antrean lama tetap boleh dikirim. Peristiwa baru berkebijakan bersama tetap terkirim masing-masing meskipun nominalnya sama.

## Perangkat dan draft lama

API memeriksa fingerprint dan hasil `request_id` sebelum menormalkan alias kategori. Gunakan kembali payload dan ID yang sama persis saat jaringan terputus. Transaksi yang sudah tersimpan mengembalikan nota aslinya. Draf panen lama dengan `category: "good"` tersimpan sebagai SKM. Pengambilan dan penjualan membaca ketiga alias telur bagus sebagai Telur Baru. Retur dari bawaan pribadi lama juga kembali ke Telur Baru.

Perintah `stock.reconcile` untuk Telur Baru memakai `warehouse_pool: true` di tingkat payload dan kategori `skm`. Kirim saldo tercatat dan hitungan fisik gabungan. Permintaan hitung fisik dari aplikasi lama menghasilkan 409 agar pengguna memuat ulang gudang sebelum menyesuaikan stok. Pemeriksaan harian baru memakai `schema_version: 3`. Lihat [pemeriksaan harian](STOCK-CHECKS.md). Batas hari tetap tengah malam WIB.
