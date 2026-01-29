@echo off
REM Binance Bot Uygulaması Başlatıcı
REM Bu dosya npm start komutunu çalıştırır

cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
echo Binance Bot başlatılıyor...
start "" npm start

REM Pencereyi kapat
exit /b 0
