@echo off

title Remove OIBus from Windows service

echo Administrator permissions required. Detecting permission...
net session >nul 2>&1
if ERRORLEVEL 1 (
    echo No Administrator permission. Please run Command Prompt as Administrator
    pause
    exit /b 1
)

set "SERVICE_NAME=OIBus"

:PARSE_PARAMETERS
if "%~1"=="" goto PARSE_PARAMETERS_DONE
if "%~1"=="-n" (
    set "SERVICE_NAME=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
shift
goto PARSE_PARAMETERS
:PARSE_PARAMETERS_DONE

rem The service name ends up as a Windows service name, a registry key path segment, and a
rem raw argument to sc.exe/nssm.exe/reg.exe - so anything outside this safe set (quotes,
rem backslashes, shell metacharacters such as & | > < ^) could corrupt those commands or
rem break out of their intended argument. Reject it outright rather than trying to escape
rem it differently for every consumer.
echo %SERVICE_NAME%| findstr /r /v /c:"^[A-Za-z0-9 ._-]*$" >nul
if not ERRORLEVEL 1 (
    echo ERROR: Service name "%SERVICE_NAME%" contains characters that are not allowed.
    echo Allowed characters: letters, digits, spaces, dots, hyphens and underscores.
    pause
    exit /b 1
)

rem Look up the data directory for this service BEFORE removing the service - "nssm remove"
rem deletes the whole Services\<name> registry key, DataDir value included.
set "DATA_DIR="
for /f "tokens=2,*" %%A in ('reg query "HKLM\SYSTEM\CurrentControlSet\Services\%SERVICE_NAME%" /v DataDir 2^>nul ^| find "DataDir"') do set "DATA_DIR=%%B"

echo Stopping "%SERVICE_NAME%" service...
nssm.exe stop "%SERVICE_NAME%"

rem Not inside a ( ) block: %DELETE_DATA% would be expanded when the block is read, before
rem set /p runs - and the ")" of the prompt would close the block.
if not defined DATA_DIR goto REMOVE_SERVICE
rem The Windows drivers (OLE DB, OPC Classic, PI) extract their helper executable from the OIBus
rem binary into binaries\helpers, or into the data folder when the account of the service cannot
rem write there: program files rather than data, removed even when the data is kept.
if exist "%DATA_DIR%\helpers" rd /s /q "%DATA_DIR%\helpers"
set "DELETE_DATA="
set /p DELETE_DATA=Do you wish to remove all data for service %SERVICE_NAME% (cache, logs...)? (y/N)
if /I not "%DELETE_DATA%"=="Y" goto REMOVE_SERVICE
rem cache/error/archive are independent top-level folders (not nested under each
rem other), and logs/ bundles both logs.db and metrics.db. certs/ only remains in a data
rem folder of a version older than 4.0.
if exist "%DATA_DIR%\cache" rd /s /q "%DATA_DIR%\cache"
if exist "%DATA_DIR%\error" rd /s /q "%DATA_DIR%\error"
if exist "%DATA_DIR%\archive" rd /s /q "%DATA_DIR%\archive"
if exist "%DATA_DIR%\logs" rd /s /q "%DATA_DIR%\logs"
if exist "%DATA_DIR%\certs" rd /s /q "%DATA_DIR%\certs"
rem The databases, the rollback journals an interrupted write leaves next to them, and the
rem init file not applied yet (or kept for the registration) with the part of it that could
rem not be applied: both may hold secrets.
for %%F in (oibus.db crypto.db oibus.db-journal crypto.db-journal oibus.init.json oibus.init.failed.json) do (
    if exist "%DATA_DIR%\%%F" del /f /q "%DATA_DIR%\%%F"
)
rem Only succeeds if now empty - matches the graphical installer's behavior of
rem leaving any other stray file in place rather than force-deleting the folder.
rd "%DATA_DIR%" 2>nul

:REMOVE_SERVICE

echo Removing "%SERVICE_NAME%" service...
nssm.exe remove "%SERVICE_NAME%" confirm

rem Remove this instance from the machine-wide registry so its folder/data directory can
rem be reused (this does not touch actual data - only the conflict-tracking registration).
reg delete "HKLM\SOFTWARE\OIBus\Instances\%SERVICE_NAME%" /f >nul 2>&1
rem Then the parent keys, once no instance is left in them ("reg delete" of a key removes its
rem subkeys too: check first that it has none). These keys hold no value, so any line "reg query"
rem prints but the key itself is a subkey: the key is kept.
set "INSTANCES_LEFT="
for /f "tokens=*" %%K in ('reg query "HKLM\SOFTWARE\OIBus\Instances" 2^>nul') do if /I not "%%K"=="HKEY_LOCAL_MACHINE\SOFTWARE\OIBus\Instances" set "INSTANCES_LEFT=1"
if not defined INSTANCES_LEFT reg delete "HKLM\SOFTWARE\OIBus\Instances" /f >nul 2>&1
set "KEY_IN_USE="
for /f "tokens=*" %%K in ('reg query "HKLM\SOFTWARE\OIBus" 2^>nul') do if /I not "%%K"=="HKEY_LOCAL_MACHINE\SOFTWARE\OIBus" set "KEY_IN_USE=1"
if not defined KEY_IN_USE reg delete "HKLM\SOFTWARE\OIBus" /f >nul 2>&1

rem nssm registers itself as the "nssm" event source of the Application log, pointing to the
rem nssm.exe run as an administrator last (the one of this folder, which just removed the service).
rem Removed with the last OIBus instance, so that it does not point to a file deleted with the
rem folder: another nssm run as an administrator registers it again.
if defined INSTANCES_LEFT goto END
set "NSSM_EVENT_SOURCE=HKLM\SYSTEM\CurrentControlSet\Services\EventLog\Application\nssm"
set "MESSAGE_FILE="
for /f "tokens=2,*" %%A in ('reg query "%NSSM_EVENT_SOURCE%" /v EventMessageFile 2^>nul ^| find "EventMessageFile"') do set "MESSAGE_FILE=%%B"
if /I "%MESSAGE_FILE%"=="%cd%\nssm.exe" reg delete "%NSSM_EVENT_SOURCE%" /f >nul 2>&1

:END

pause
