@echo off

title Install OIBus as Windows service

echo Administrator permissions required. Detecting permission...
net session >nul 2>&1
if ERRORLEVEL 1 (
    echo No Administrator permission. Please run Command Prompt as Administrator
    exit /b 1
)

set DATA_FOLDER_PATH=
set "SERVICE_NAME=OIBus"
rem The engine name of a new OIBus is the service name when -n is given, else the one of the init file
set ENGINE_NAME=
set ADMIN_USERNAME=
set ADMIN_PASSWORD=
set OIBUS_PORT=
rem Omitted, the init file decides: a new OIBus serves HTTPS by default, with a self-signed certificate it
rem generates at its first start
set OIBUS_HTTPS=
rem A new service runs under its virtual account NT SERVICE\<service name>, an existing one keeps its account, unless
rem -account virtual or -account LocalSystem is given
set "SERVICE_ACCOUNT="
rem The init file to configure the new OIBus with, the template of OIBus when none is given
set INIT_FILE=

:PARSE_PARAMETERS
if "%~1"=="" goto PARSE_PARAMETERS_DONE
if "%~1"=="-n" (
    set "SERVICE_NAME=%~2"
    set "ENGINE_NAME=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-c" (
    set "DATA_FOLDER_PATH=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-u" (
    set "ADMIN_USERNAME=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-p" (
    set "ADMIN_PASSWORD=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-port" (
    set "OIBUS_PORT=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-https" (
    set "OIBUS_HTTPS=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-account" (
    set "SERVICE_ACCOUNT=%~2"
    shift
    shift
    goto PARSE_PARAMETERS
)
if "%~1"=="-i" (
    set "INIT_FILE=%~2"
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
    exit /b 1
)

rem -port must be a plain number. Only checked when given: with an empty value, "echo|"
rem would print "ECHO is off." and fail the check.
if not defined OIBUS_PORT goto PORT_OK
echo %OIBUS_PORT%| findstr /r "^[1-9][0-9]*$" >nul
if ERRORLEVEL 1 goto PORT_INVALID
if not "%OIBUS_PORT:~5%"=="" goto PORT_INVALID
if %OIBUS_PORT% GTR 65535 goto PORT_INVALID
goto PORT_OK
:PORT_INVALID
echo ERROR: Port "%OIBUS_PORT%" must be a number between 1 and 65535.
exit /b 1
:PORT_OK

rem -https must be true or false (any case)
if not defined OIBUS_HTTPS goto HTTPS_OK
if /I "%OIBUS_HTTPS%"=="true" (
    set "OIBUS_HTTPS=true"
    goto HTTPS_OK
)
if /I "%OIBUS_HTTPS%"=="false" (
    set "OIBUS_HTTPS=false"
    goto HTTPS_OK
)
echo ERROR: -https "%OIBUS_HTTPS%" must be true or false.
exit /b 1
:HTTPS_OK

if "%SERVICE_ACCOUNT%"=="" goto ACCOUNT_OK
if /I "%SERVICE_ACCOUNT%"=="virtual" goto ACCOUNT_OK
if /I "%SERVICE_ACCOUNT%"=="LocalSystem" goto ACCOUNT_OK
echo ERROR: -account "%SERVICE_ACCOUNT%" must be virtual or LocalSystem.
exit /b 1
:ACCOUNT_OK

if not defined INIT_FILE goto INIT_FILE_OK
if exist "%INIT_FILE%" goto INIT_FILE_FOUND
echo ERROR: The init file "%INIT_FILE%" does not exist.
exit /b 1
:INIT_FILE_FOUND
for %%F in ("%INIT_FILE%") do set "INIT_FILE=%%~fF"
:INIT_FILE_OK
if defined DATA_FOLDER_PATH for %%F in ("%DATA_FOLDER_PATH%") do set "DATA_FOLDER_PATH=%%~fF"

rem The binaries and the tools are found next to this script, whatever folder it is run from (a
rem scheduled task starts in C:\Windows\System32): the paths given above are made absolute first
cd /d "%~dp0"

goto CHECK
:INPUT
SET /P DATA_FOLDER_PATH=Enter the directory in which you want to save all your OIBus related data, caches, and logs (example: C:\OIBusData):
:CHECK
if "%DATA_FOLDER_PATH%"==""  (
    goto INPUT
)

rem A literal " in the data directory could break out of the quoted arguments it is later
rem embedded in (nssm AppParameters, go.bat) - and it is not a legal Windows path character
rem anyway, so rejecting it costs nothing legitimate.
echo %DATA_FOLDER_PATH%| findstr /c:"\"" >nul
if not ERRORLEVEL 1 (
    echo ERROR: The data directory must not contain a " character.
    exit /b 1
)

rem A trailing backslash would escape the closing quote of the icacls arguments
set "ACL_DATA_FOLDER=%DATA_FOLDER_PATH%"
if "%ACL_DATA_FOLDER:~-1%"=="\" set "ACL_DATA_FOLDER=%ACL_DATA_FOLDER:~0,-1%"
if exist "%DATA_FOLDER_PATH%" goto DATA_FOLDER_READY
mkdir "%DATA_FOLDER_PATH%"
rem A new data folder holds the configuration, the key of the secrets and the private key of OIBus: restrict it to
rem LocalSystem and the administrators, removing the inherited permissions (such as the read access of the users).
rem Well-known SIDs, so that it also works on a localized Windows. The virtual account of the service is added once
rem the service exists. The other permissions of an existing data folder are left to the administrator.
icacls "%ACL_DATA_FOLDER%" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" >nul
if ERRORLEVEL 1 echo WARNING: Could not restrict the access to "%DATA_FOLDER_PATH%" to the administrators. Restrict it in its security properties.
:DATA_FOLDER_READY

rem Every OIBus instance must have its own binaries folder and its own data folder. Check
rem the machine-wide instance registry (HKLM\SOFTWARE\OIBus\Instances, shared with the
rem graphical installer) before touching anything, so two instances can never end up
rem sharing either one.
set "APP_DIR=%cd%"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
set "CHECK_DATA_DIR=%DATA_FOLDER_PATH%"
if not "%CHECK_DATA_DIR:~-2%"==":\" if "%CHECK_DATA_DIR:~-1%"=="\" set "CHECK_DATA_DIR=%CHECK_DATA_DIR:~0,-1%"

set "CONFLICT_NAME="
set "CONFLICT_KIND="
for /f "delims=" %%K in ('reg query "HKLM\SOFTWARE\OIBus\Instances" 2^>nul') do call :CHECK_INSTANCE_CONFLICT "%%K"
if defined CONFLICT_NAME (
    echo ERROR: The %CONFLICT_KIND% is already used by OIBus instance "%CONFLICT_NAME%".
    echo Each OIBus instance must have its own installation folder and its own data directory.
    exit /b 1
)

rem The init file of a new OIBus, applied at its first start: the file given with -i (or the
rem template of OIBus) with the options given above (an option omitted keeps the value of the
rem file). OIBus writes it itself, after checking it, and writes nothing when the data folder
rem already has a configuration. The options are given through the environment, so that no
rem character of the password needs escaping.
set "DEFAULT_PORT=%OIBUS_PORT%"
set "DEFAULT_HTTPS=%OIBUS_HTTPS%"
set ADMIN_USERNAME_FILE=
set ADMIN_PASSWORD_FILE=
if defined INIT_FILE (
    "%cd%\binaries\oibus.exe" --config "%DATA_FOLDER_PATH%" --prepareInit "%INIT_FILE%"
) else (
    "%cd%\binaries\oibus.exe" --config "%DATA_FOLDER_PATH%" --prepareInit
)
if ERRORLEVEL 1 (
    echo ERROR: The init file could not be written. Terminating installation process.
    exit /b 1
)

rem An existing instance keeps its account: its connectors may need files that only this account reaches. Read before
rem the service is installed again (nssm install keeps the account of an existing service).
if not "%SERVICE_ACCOUNT%"=="" goto ACCOUNT_CHOSEN
set "SERVICE_ACCOUNT=virtual"
set "CURRENT_ACCOUNT="
for /f "tokens=2,*" %%A in ('reg query "HKLM\SYSTEM\CurrentControlSet\Services\%SERVICE_NAME%" /v ObjectName 2^>nul ^| findstr /i "ObjectName"') do set "CURRENT_ACCOUNT=%%B"
if not defined CURRENT_ACCOUNT goto ACCOUNT_CHOSEN
if /I "%CURRENT_ACCOUNT%"=="NT SERVICE\%SERVICE_NAME%" goto ACCOUNT_CHOSEN
set "SERVICE_ACCOUNT=keep"
echo "%SERVICE_NAME%" keeps running as %CURRENT_ACCOUNT%. To run it under its virtual account, run this script again with -account virtual.
:ACCOUNT_CHOSEN

echo Stopping %SERVICE_NAME% service...
nssm.exe stop "%SERVICE_NAME%" >nul 2>&1

@echo Installing %SERVICE_NAME% as Windows service...
date /T >> install.log
time /T >> install.log
nssm.exe install "%SERVICE_NAME%" "%cd%\oibus-launcher.exe"
@echo nssm.exe install "%SERVICE_NAME%" "%cd%\oibus-launcher.exe" >> install.log

nssm.exe set "%SERVICE_NAME%" Application "%cd%\oibus-launcher.exe"
@echo nssm.exe set "%SERVICE_NAME%" Application "%cd%\oibus-launcher.exe" >> install.log

nssm.exe set "%SERVICE_NAME%" AppParameters "--config \"%DATA_FOLDER_PATH%\""
@echo nssm.exe set "%SERVICE_NAME%" AppParameters "--config \"%DATA_FOLDER_PATH%\"" >> install.log

nssm.exe set "%SERVICE_NAME%" AppDirectory "%cd%"
@echo nssm.exe set "%SERVICE_NAME%" AppDirectory "%cd%" >> install.log
nssm.exe set "%SERVICE_NAME%" AppNoConsole 1 >> install.log
@echo nssm.exe set "%SERVICE_NAME%" AppNoConsole 1

rem The service runs under its virtual account NT SERVICE\<service name>, which only gets the data folder and what the
rem launcher changes to install the updates: a flaw in OIBus does not give the rights of LocalSystem on the machine.
rem -account LocalSystem keeps the service running as LocalSystem, for the connectors needing it (local OPC Classic
rem servers allowing only SYSTEM and administrators).
if /I "%SERVICE_ACCOUNT%"=="keep" goto KEEP_ACCOUNT
if /I "%SERVICE_ACCOUNT%"=="LocalSystem" goto LOCAL_SYSTEM_ACCOUNT
@echo Running "%SERVICE_NAME%" as NT SERVICE\%SERVICE_NAME%...
sc.exe config "%SERVICE_NAME%" obj= "NT SERVICE\%SERVICE_NAME%" >> install.log
if ERRORLEVEL 1 (
    echo ERROR: Could not run the service as NT SERVICE\%SERVICE_NAME%. Install it with -account LocalSystem instead.
    exit /b 1
)
icacls "%ACL_DATA_FOLDER%" /grant "NT SERVICE\%SERVICE_NAME%:(OI)(CI)F" >nul
if ERRORLEVEL 1 echo WARNING: Could not give NT SERVICE\%SERVICE_NAME% the data folder "%DATA_FOLDER_PATH%". Give it full control in its security properties.
call :GRANT_UPDATE_RIGHTS
goto ACCOUNT_DONE
:KEEP_ACCOUNT
rem A kept account other than LocalSystem must reach the data folder, even a new one restricted above (.\user is a local
rem account, which icacls names COMPUTER\user)
if /I "%CURRENT_ACCOUNT%"=="LocalSystem" goto ACCOUNT_DONE
set "KEPT_ACCOUNT=%CURRENT_ACCOUNT%"
if "%KEPT_ACCOUNT:~0,2%"==".\" set "KEPT_ACCOUNT=%COMPUTERNAME%\%KEPT_ACCOUNT:~2%"
icacls "%ACL_DATA_FOLDER%" /grant "%KEPT_ACCOUNT%:(OI)(CI)F" >nul
if ERRORLEVEL 1 echo WARNING: Could not give %KEPT_ACCOUNT% the data folder "%DATA_FOLDER_PATH%". Give it full control in its security properties.
goto ACCOUNT_DONE
:LOCAL_SYSTEM_ACCOUNT
sc.exe config "%SERVICE_NAME%" obj= LocalSystem >> install.log
:ACCOUNT_DONE

@echo Starting "%SERVICE_NAME%" service...
nssm.exe start "%SERVICE_NAME%"

rem Record this instance in the same machine-wide registry the graphical installer uses,
rem so future installs (script- or wizard-based) can detect folder/data clashes against it.
reg add "HKLM\SYSTEM\CurrentControlSet\Services\%SERVICE_NAME%" /v DataDir /t REG_SZ /d "%DATA_FOLDER_PATH%" /f >nul
reg add "HKLM\SOFTWARE\OIBus\Instances\%SERVICE_NAME%" /v AppDir /t REG_SZ /d "%APP_DIR%" /f >nul
reg add "HKLM\SOFTWARE\OIBus\Instances\%SERVICE_NAME%" /v DataDir /t REG_SZ /d "%DATA_FOLDER_PATH%" /f >nul

@echo Creating go.bat
@echo> go.bat echo Stopping "%SERVICE_NAME%" service... You can restart it from the Windows Service Manager
@echo>> go.bat nssm.exe stop "%SERVICE_NAME%"
@echo>> go.bat "%cd%\oibus-launcher.exe" --config "%DATA_FOLDER_PATH%"
type go.bat

exit /b 0

rem --- Subroutines ---

rem Called once per subkey found under HKLM\SOFTWARE\OIBus\Instances. Sets CONFLICT_NAME /
rem CONFLICT_KIND (in the caller's scope) if this OTHER instance (any name but our own)
rem already claims our chosen installation folder or data directory.
:CHECK_INSTANCE_CONFLICT
setlocal
set "SUBKEY=%~1"
set "OTHER_NAME=%SUBKEY:HKEY_LOCAL_MACHINE\SOFTWARE\OIBus\Instances\=%"
if /I "%OTHER_NAME%"=="%SERVICE_NAME%" (
    endlocal
    exit /b 0
)
set "OTHER_APPDIR="
set "OTHER_DATADIR="
for /f "tokens=2,*" %%A in ('reg query "%SUBKEY%" /v AppDir 2^>nul ^| find "AppDir"') do set "OTHER_APPDIR=%%B"
for /f "tokens=2,*" %%A in ('reg query "%SUBKEY%" /v DataDir 2^>nul ^| find "DataDir"') do set "OTHER_DATADIR=%%B"
if "%OTHER_APPDIR:~-1%"=="\" set "OTHER_APPDIR=%OTHER_APPDIR:~0,-1%"
if not "%OTHER_DATADIR:~-2%"==":\" if "%OTHER_DATADIR:~-1%"=="\" set "OTHER_DATADIR=%OTHER_DATADIR:~0,-1%"
set "MATCH_KIND="
if /I "%OTHER_APPDIR%"=="%APP_DIR%" set "MATCH_KIND=installation folder"
if /I "%OTHER_DATADIR%"=="%CHECK_DATA_DIR%" set "MATCH_KIND=data directory"
endlocal & if not "%MATCH_KIND%"=="" (set "CONFLICT_NAME=%OTHER_NAME%" & set "CONFLICT_KIND=%MATCH_KIND%")
exit /b 0

rem The launcher installs the updates in the installation folder. The virtual account may create files and folders
rem there (the downloaded update, update.json), and change what it created, but not the files administrators run
rem (go.bat, nssm.exe, uninstall.bat, the uninstaller of the graphical installer): no inherited right on the folder.
rem It may change the binaries, the launcher and the update and backup folders.
:GRANT_UPDATE_RIGHTS
set "UPDATE_ERROR="
icacls "%APP_DIR%" /grant "NT SERVICE\%SERVICE_NAME%:(RX,WD,AD)" "*S-1-3-0:(OI)(CI)(IO)M" >nul || set "UPDATE_ERROR=1"
for %%D in (binaries update backup) do (
    if not exist "%APP_DIR%\%%D" mkdir "%APP_DIR%\%%D"
    icacls "%APP_DIR%\%%D" /grant "NT SERVICE\%SERVICE_NAME%:(OI)(CI)M" >nul || set "UPDATE_ERROR=1"
)
for %%F in (oibus-launcher.exe oibus-launcher_backup.exe update.json) do (
    if exist "%APP_DIR%\%%F" icacls "%APP_DIR%\%%F" /grant "NT SERVICE\%SERVICE_NAME%:M" >nul || set "UPDATE_ERROR=1"
)
if defined UPDATE_ERROR echo WARNING: Could not give NT SERVICE\%SERVICE_NAME% the rights to install the updates in "%APP_DIR%".
exit /b 0
