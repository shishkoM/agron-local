@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || goto :missing
where go >nul 2>&1 || goto :missing
call npm ci --no-audit --no-fund || goto :fail
call npm run build || goto :fail
call npm test || goto :fail
pushd desktop
go test ./... || (popd & goto :fail)
popd
echo Built successfully - dist\Agron-Portable.exe and dist\Agron-Index-Converter.exe
if not defined CI pause
exit /b 0
:missing
echo Install Node.js 24 LTS and Go 1.24.11 or newer.
:fail
echo Build failed. Review the messages above.
if not defined CI pause
exit /b 1
