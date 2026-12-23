; --- Dynamic Definitions ---

; 1. Handle Application Version
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0-LOCAL"
#endif

; --- Standard Definitions ---
#define MyAppName "OIBus"
#define MyAppPublisher "Optimistik SAS"
#define MyAppURL "https://oibus.optimistik.com/"
#define PublisherURL "https://optimistik.com/"
#define GitHubURL "https://github.com/OptimistikSAS/OIBus"
#define MyDateTime GetDateTimeString('yyyy/mm/dd hh:nn:ss', '-', ':')

[Setup]
; --- Signing Configuration ---
#ifdef EnableSigning
  SignedUninstaller=yes
  ; Use the "KMSSign" tool.
    ; The definition of this tool is passed via the command line (/SKMSSign=...)
    SignTool=KMSSign $f
#else
  SignedUninstaller=no
#endif

; App Metadata
AppId=A4DCC920-510F-4D9D-AD02-67AA402EC010
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#PublisherURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}

; Architecture & Paths
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={autopf}\{#MyAppName}
OutputDir=..\..\bin\win-setup-release
OutputBaseFilename=oibus-setup

; Settings
Compression=lzma
SolidCompression=yes
DirExistsWarning=yes
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=admin
UsePreviousAppDir=no
UserInfoPage=no
; nssm registers itself as an event source (EventMessageFile = {app}\nssm.exe), so the Windows
; Event Log service keeps it open: the Restart Manager would then ask to close "Windows Event Log".
; OIBus processes running from {app} are stopped by PrepareToInstall instead.
CloseApplicationsFilterExcludes=nssm.exe

; Visuals
SetupIconFile=..\..\..\frontend\public\favicon.ico
WizardImageFile=installer_oibus.bmp
WizardSmallImageFile=installer_small.bmp
WizardStyle=modern
WizardSizePercent=100
LicenseFile=..\..\..\LICENSE

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Dirs]
Name: {app}\binaries
Name: {app}\update
Name: {app}\backup

[Files]
Source: "..\..\bin\win-x64\binaries\oibus.exe"; DestDir: "{app}\binaries"; Flags: ignoreversion
; nssm.exe never changes and may be held open by the Windows Event Log service: keep the existing one
Source: "..\..\bin\win-x64\nssm.exe"; DestDir: "{app}"; Flags: onlyifdoesntexist
Source: "..\..\bin\win-x64\oibus-launcher.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\bin\win-x64\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
#ifdef EnableSigning
  Source: "..\..\bin\win-x64\oibus-sbom.json"; DestDir: "{app}"; Flags: ignoreversion
#endif

[Registry]
; We use the dynamic {code:GetServiceName} to create a unique registry key for this service instance
Root: HKLM; Subkey: "SYSTEM\CurrentControlSet\Services\{code:GetServiceName}"; ValueType: string; ValueName: "DataDir"; ValueData: "{code:GetDataDir}"; Flags: uninsdeletevalue

; Machine-wide directory of every installed OIBus instance, independent of any single
; instance's own {app} folder. Used to make sure two instances never end up sharing the
; same binaries or data folder. Cleaned up automatically when this instance is uninstalled, the
; parent keys too once no instance is left (the uninstaller handles the entries in reverse order).
Root: HKLM; Subkey: "SOFTWARE\OIBus"; Flags: uninsdeletekeyifempty
Root: HKLM; Subkey: "SOFTWARE\OIBus\Instances"; Flags: uninsdeletekeyifempty
Root: HKLM; Subkey: "SOFTWARE\OIBus\Instances\{code:GetServiceName}"; ValueType: string; ValueName: "AppDir"; ValueData: "{app}"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKLM; Subkey: "SOFTWARE\OIBus\Instances\{code:GetServiceName}"; ValueType: string; ValueName: "DataDir"; ValueData: "{code:GetDataDir}"; Flags: uninsdeletevalue

[Messages]
WelcomeLabel2=This will install [name/ver] on your computer.%n%n%nIMPORTANT:%nOIBus requires a modern web browser for configuration (Chrome, Firefox, Edge, Safari, etc.). Internet Explorer is not supported.

[UninstallDelete]
Name: "{app}\install.log"; Type: files
Name: "{app}\go.bat"; Type: files
; We must delete the service name file used by the uninstaller
Name: "{app}\service.name"; Type: files
; Left by a remote update interrupted before the launcher cleaned them up
Name: "{app}\oibus-launcher_backup.exe"; Type: files
Name: "{app}\update.json"; Type: files
; Not replaced when it exists (onlyifdoesntexist): removed here whatever the uninstall log holds
Name: "{app}\nssm.exe"; Type: files

Name: "{app}\binaries"; Type: filesandordirs
Name: "{app}\update"; Type: filesandordirs
Name: "{app}\backup"; Type: filesandordirs
Name: "{app}"; Type: dirifempty

[Code]
var
  OverwriteConfig: boolean;
  ConfExists: boolean;

  // Custom Page UI Elements
  ConfigPage: TWizardPage;
  ServiceNameEdit: TNewEdit;
  DataDirEdit: TNewEdit;
  VirtualAccountCheckBox: TNewCheckBox;

  AdminPage: TWizardPage;
  AdminUsernameEdit: TNewEdit;
  AdminPasswordEdit: TNewEdit;
  PortEdit: TNewEdit;
  HttpsCheckBox: TNewCheckBox;

  // Global variables to store user choices
  FinalServiceName: String;
  FinalDataDir: String;
  FinalAdminUsername: String;
  FinalAdminPassword: String;
  FinalPort: String;
  FinalHttps: Boolean;
  FinalVirtualAccount: Boolean;
  // An existing service keeps its account (FinalCurrentAccount) unless moved to its virtual account on purpose
  FinalKeepAccount: Boolean;
  FinalCurrentAccount: String;

  // The init file given with /INITFILE=, absolute, and whether OIBus could not write the init file of the new OIBus
  InitFilePath: String;
  InitFileFailed: Boolean;

  // Other services sharing this (legacy) install folder that were running before the files
  // were replaced: they had to be stopped too, and are restarted once Setup is done.
  ServicesToRestart: TStringList;

// --- Getter Functions for [Registry] ---

function GetDataDir(Param: String): String;
begin
  Result := FinalDataDir;
end;

function GetServiceName(Param: String): String;
begin
  Result := FinalServiceName;
end;

// --- Helper Functions ---

// Runs Prog and waits for it. Returns True only if it ran AND exited with code 0; otherwise
// ErrorMsg describes what went wrong.
function RunCmd(const Prog, Params, WorkingDir: String; var ErrorMsg: String): Boolean;
var
  ResultCode: Integer;
begin
  Log('Running: ' + Prog + ' ' + Params);
  if not Exec(Prog, Params, WorkingDir, SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    ErrorMsg := SysErrorMessage(ResultCode)
  else if ResultCode <> 0 then
    ErrorMsg := 'exited with code ' + IntToStr(ResultCode)
  else
    ErrorMsg := '';
  Result := ErrorMsg = '';
  if not Result then
    Log('Failed: ' + ErrorMsg);
end;

function ExecCmd(Prog: string; Params: string; WorkingDir: string): Boolean;
var
  ErrorMsg: String;
begin
  Result := RunCmd(Prog, Params, WorkingDir, ErrorMsg);
  if not Result then
    SuppressibleMsgBox('ERROR: Failed to execute: ' + Prog + ' ' + Params + #13#10 + 'Error-message: ' + ErrorMsg, mbError, MB_OK, IDOK);
end;

// --- Instance Isolation ---
// Every instance gets its own binaries folder AND its own data folder; the two must never
// be shared between instances. "SOFTWARE\OIBus\Instances\<name>" (written via [Registry])
// is the machine-wide directory of already-installed instances we check against.

const
  InstancesRegKey = 'SOFTWARE\OIBus\Instances';
  NssmEventSourceRegKey = 'SYSTEM\CurrentControlSet\Services\EventLog\Application\nssm';

// The service name ends up as a Windows service name, a registry key path segment, and a
// raw argument to sc.exe/nssm.exe - so anything outside this safe set (quotes, backslashes,
// ...) could corrupt those commands or break out of their intended argument. Reject it
// outright rather than trying to escape it differently for every consumer.
function IsValidServiceName(const S: String): Boolean;
var
  I: Integer;
  C: Char;
begin
  Result := Length(S) > 0;
  if not Result then Exit;
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if not (((C >= 'A') and (C <= 'Z')) or ((C >= 'a') and (C <= 'z')) or
            ((C >= '0') and (C <= '9')) or (C = ' ') or (C = '.') or (C = '_') or (C = '-')) then
    begin
      Result := False;
      Exit;
    end;
  end;
end;

// Strips characters that are illegal in a Windows path component, for use when deriving a
// suggested folder name from a free-text service name.
function SanitizeDirName(const S: String): String;
var
  I: Integer;
  C: Char;
  Cleaned: String;
begin
  Cleaned := '';
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if (C = '\') or (C = '/') or (C = ':') or (C = '*') or (C = '?') or (C = '"') or (C = '<') or (C = '>') or (C = '|') then
      Cleaned := Cleaned + '_'
    else
      Cleaned := Cleaned + C;
  end;
  Result := Trim(Cleaned);
end;

// True if some OTHER already-installed instance (any recorded name except IgnoreName) has
// ValueName equal to CompareValue (path comparison, case-insensitive, trailing-backslash
// insensitive) under its own SOFTWARE\OIBus\Instances\<name> key. Sets OwnerName to that
// other instance's service name.
function FindConflictingInstance(const ValueName, CompareValue, IgnoreName: String; var OwnerName: String): Boolean;
var
  Names: TArrayOfString;
  I: Integer;
  ExistingValue: String;
  Normalized: String;
begin
  Result := False;
  Normalized := RemoveBackslashUnlessRoot(CompareValue);

  if not RegGetSubkeyNames(HKLM, InstancesRegKey, Names) then
    Exit;

  for I := 0 to GetArrayLength(Names) - 1 do
  begin
    if CompareText(Names[I], IgnoreName) = 0 then Continue;

    if RegQueryStringValue(HKLM, InstancesRegKey + '\' + Names[I], ValueName, ExistingValue) then
    begin
      if CompareText(RemoveBackslashUnlessRoot(ExistingValue), Normalized) = 0 then
      begin
        OwnerName := Names[I];
        Result := True;
        Exit;
      end;
    end;
  end;
end;

// --- Multi-Instance Service Manifest ---
// {app}\service.name lists every service instance (one per line) that shares this
// installation's binaries folder, so the Uninstaller can find and clean up ALL of them
// instead of only the one installed most recently.

function GetServiceManifestPath(): String;
begin
  Result := ExpandConstant('{app}\service.name');
end;

// Loads the manifest into Names. Caller must free Names.
procedure LoadServiceManifest(Names: TStringList);
begin
  Names.Clear;
  if FileExists(GetServiceManifestPath()) then
    Names.LoadFromFile(GetServiceManifestPath());
  // Backward compatibility / safety net: very old installs (or a manually cleared file)
  // may have no manifest at all even though the default service is present.
  if Names.Count = 0 then
    Names.Add('OIBus');
end;

procedure AddServiceNameToManifest(const ServiceName: String);
var
  Names: TStringList;
begin
  Names := TStringList.Create;
  try
    if FileExists(GetServiceManifestPath()) then
      Names.LoadFromFile(GetServiceManifestPath());
    if Names.IndexOf(ServiceName) = -1 then
      Names.Add(ServiceName);
    Names.SaveToFile(GetServiceManifestPath());
  finally
    Names.Free;
  end;
end;

// --- Stopping Running Processes ---
// Files in {app} cannot be replaced or deleted while a process runs them: nssm.exe (the
// service process itself), oibus-launcher.exe and binaries\oibus.exe. "sc stop" only REQUESTS
// a stop and returns right away (and nssm needs several seconds to stop the launcher), so we
// wait until each service is really stopped, then kill whatever still runs from {app} (a
// launcher started from go.bat, an orphaned oibus.exe...). WMI is used to read service and
// process states because sc.exe output is localized.

const
  ServiceStopTimeoutSec = 60;
  ServiceStartTimeoutSec = 60;
  ProcessKillTimeoutSec = 15;

function GetWmi(): Variant;
var
  Locator: Variant;
begin
  Locator := CreateOleObject('WbemScripting.SWbemLocator');
  Result := Locator.ConnectServer('.', 'root\CIMV2');
end;

function WqlQuote(const S: String): String;
begin
  Result := S;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '''', '\''', True);
  Result := '''' + Result + '''';
end;

function IsUnderFolder(const FilePath, Folder: String): Boolean;
begin
  Result := Pos(Lowercase(AddBackslash(Folder)), Lowercase(RemoveQuotes(FilePath))) = 1;
end;

function ServiceExists(const ServiceName: String): Boolean;
var
  ResultCode: Integer;
begin
  // sc query exits with 1060 (ERROR_SERVICE_DOES_NOT_EXIST) for an unknown service
  Result := Exec('sc.exe', 'query "' + ServiceName + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

// State of a service as reported by WMI ('Running', 'Stopped', 'Stop Pending'...), or '' if it does not exist.
function GetServiceState(Wmi: Variant; const ServiceName: String): String;
var
  Services, Service: Variant;
begin
  Result := '';
  Services := Wmi.ExecQuery('SELECT State FROM Win32_Service WHERE Name = ' + WqlQuote(ServiceName));
  if Services.Count > 0 then
  begin
    Service := Services.ItemIndex(0);
    Result := Service.State;
  end;
end;

// Adds to Names every service whose executable (nssm.exe) lives in AppDir: they all lock its files.
procedure AddServicesInFolder(Wmi: Variant; const AppDir: String; Names: TStringList);
var
  Services, Service: Variant;
  I: Integer;
  ServiceName: String;
begin
  Services := Wmi.ExecQuery('SELECT Name, PathName FROM Win32_Service WHERE PathName LIKE ''%nssm.exe%''');
  for I := 0 to Services.Count - 1 do
  begin
    Service := Services.ItemIndex(I);
    if not VarIsNull(Service.PathName) then
      if IsUnderFolder(Service.PathName, AppDir) then
      begin
        ServiceName := Service.Name;
        if Names.IndexOf(ServiceName) = -1 then
          Names.Add(ServiceName);
      end;
  end;
end;

// Asks the service to stop and waits until it really is. Returns False on timeout.
function StopServiceAndWait(Wmi: Variant; const ServiceName: String): Boolean;
var
  ResultCode, I: Integer;
  State: String;
begin
  Result := True;
  State := GetServiceState(Wmi, ServiceName);
  if (State = '') or (State = 'Stopped') then Exit;

  Log('Stopping service "' + ServiceName + '" (state: ' + State + ')');
  Exec('sc.exe', 'stop "' + ServiceName + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  for I := 1 to ServiceStopTimeoutSec * 2 do
  begin
    Sleep(500);
    State := GetServiceState(Wmi, ServiceName);
    if (State = '') or (State = 'Stopped') then Exit;
  end;
  Log('Service "' + ServiceName + '" did not stop in ' + IntToStr(ServiceStopTimeoutSec) + 's (state: ' + State + ')');
  Result := False;
end;

// Waits until the service is running: "nssm start" gives up while the service is still
// "Start Pending" (exit code 1), which happens on a busy machine even though the service
// starts fine a few seconds later. Returns as soon as the service is running or has
// stopped; only a service still starting waits for the whole timeout. State is the last
// state seen ('' if the service does not exist).
function WaitForServiceRunning(const ServiceName: String; var State: String): Boolean;
var
  Wmi: Variant;
  I: Integer;
begin
  Wmi := GetWmi();
  for I := 0 to ServiceStartTimeoutSec * 2 do
  begin
    if I > 0 then Sleep(500);
    State := GetServiceState(Wmi, ServiceName);
    if (State = 'Running') or (State = '') or (State = 'Stopped') then Break;
  end;
  Result := State = 'Running';
  if not Result then
    Log('Service "' + ServiceName + '" is not running (state: ' + State + ')');
end;

// Counts the ImageName processes running from AppDir, killing them (with their children) if Kill is set.
function ProcessesInFolder(Wmi: Variant; const ImageName, AppDir: String; Kill: Boolean): Integer;
var
  Processes, Process: Variant;
  I, Pid, ResultCode: Integer;
begin
  Result := 0;
  Processes := Wmi.ExecQuery('SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = ' + WqlQuote(ImageName));
  for I := 0 to Processes.Count - 1 do
  begin
    Process := Processes.ItemIndex(I);
    if not VarIsNull(Process.ExecutablePath) then
      if IsUnderFolder(Process.ExecutablePath, AppDir) then
      begin
        Result := Result + 1;
        if Kill then
        begin
          Pid := Process.ProcessId;
          Log('Killing ' + ImageName + ' (PID ' + IntToStr(Pid) + ')');
          Exec('taskkill.exe', '/F /T /PID ' + IntToStr(Pid), '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
        end;
      end;
  end;
end;

// Counts the OIBus processes running from AppDir, killing them if Kill is set. Top of the tree first: nssm restarts a
// dead launcher, and the launcher restarts a dead oibus.exe. The helpers of the Windows drivers (binaries\helpers) stop
// after OIBus: one waiting for its server can still be running.
function OIBusProcessesInFolder(Wmi: Variant; const AppDir: String; Kill: Boolean): Integer;
var
  Names: TArrayOfString;
  I: Integer;
begin
  SetArrayLength(Names, 6);
  Names[0] := 'nssm.exe';
  Names[1] := 'oibus-launcher.exe';
  Names[2] := 'oibus.exe';
  Names[3] := 'OIBusOleDbWindows.exe';
  Names[4] := 'OIBusOpcClassicWindows.exe';
  Names[5] := 'OIBusPiWindows.exe';
  Result := 0;
  for I := 0 to GetArrayLength(Names) - 1 do
    Result := Result + ProcessesInFolder(Wmi, Names[I], AppDir, Kill);
end;

// Kills every OIBus process still running from AppDir. Returns False if some survive.
function KillProcessesInFolder(Wmi: Variant; const AppDir: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  OIBusProcessesInFolder(Wmi, AppDir, True);
  for I := 1 to ProcessKillTimeoutSec * 2 do
  begin
    if OIBusProcessesInFolder(Wmi, AppDir, False) = 0 then Exit;
    Sleep(500);
  end;
  Result := False;
end;

// Stops the services listed in Names plus every service running from AppDir (added to Names),
// then kills any OIBus process left in AppDir. The services that were running are added to
// WasRunning. Returns '' on success, an error message otherwise.
function StopOIBusInFolder(const AppDir: String; Names, WasRunning: TStringList): String;
var
  Wmi: Variant;
  I: Integer;
begin
  Result := '';
  try
    Wmi := GetWmi();
    AddServicesInFolder(Wmi, AppDir, Names);
    for I := 0 to Names.Count - 1 do
    begin
      if GetServiceState(Wmi, Names[I]) = 'Running' then
        WasRunning.Add(Names[I]);
      // On timeout, the service process (nssm.exe) is killed below with the rest
      StopServiceAndWait(Wmi, Names[I]);
    end;
    if not KillProcessesInFolder(Wmi, AppDir) then
      Result := 'Some OIBus processes are still running from "' + AppDir + '".';
  except
    Result := 'Could not stop OIBus: ' + GetExceptionMessage;
  end;
end;

// --- UI Logic (Service Name + Data Dir Page) ---

procedure OnBrowseButtonClick(Sender: TObject);
var
  Dir: String;
begin
  Dir := DataDirEdit.Text;
  if BrowseForFolder('Select OIBus Data Directory', Dir, True) then
  begin
    DataDirEdit.Text := Dir;
  end;
end;

// /INITFILE= is read relatively to the folder Setup is run from, and checked before anything is installed
function InitializeSetup(): Boolean;
begin
  Result := True;
  InitFileFailed := False;
  InitFilePath := ExpandConstant('{param:INITFILE|}');
  if InitFilePath = '' then Exit;
  InitFilePath := ExpandFileName(InitFilePath);
  if not FileExists(InitFilePath) then
  begin
    SuppressibleMsgBox('ERROR: The init file "' + InitFilePath + '" does not exist.', mbCriticalError, MB_OK, IDOK);
    Result := False;
  end;
end;

// Setup ends with the code 1 when the init file could not be written, for the deployment tools running it silently
function GetCustomSetupExitCode(): Integer;
begin
  if InitFileFailed then
    Result := 1
  else
    Result := 0;
end;

procedure InitializeWizard();
var
  lblService, lblData, lblAccount, lblAdminUser, lblAdminPass, lblPort: TNewStaticText;
  btnBrowse: TButton;
begin
  // Create the Custom Page. Anchored right after the License page (i.e. BEFORE the native
  // Select Destination Directory page) so that once the service name is known, we can
  // suggest a non-colliding default install folder before that page is even shown.
  ConfigPage := CreateCustomPage(wpLicense, 'Service Configuration', 'Configure the Windows Service and Data Storage');

  // 1. Service Name Section
  lblService := TNewStaticText.Create(ConfigPage);
  lblService.Parent := ConfigPage.Surface;
  lblService.Caption := 'Service Name (Unique name for this instance):';
  lblService.Top := 0;
  lblService.Left := 0;
  lblService.Width := ConfigPage.SurfaceWidth;

  ServiceNameEdit := TNewEdit.Create(ConfigPage);
  ServiceNameEdit.Parent := ConfigPage.Surface;
  ServiceNameEdit.Text := 'OIBus'; // Default Value
  ServiceNameEdit.Top := lblService.Top + lblService.Height + ScaleY(8);
  ServiceNameEdit.Left := 0;
  ServiceNameEdit.Width := ConfigPage.SurfaceWidth;

  // 2. Data Directory Section
  lblData := TNewStaticText.Create(ConfigPage);
  lblData.Parent := ConfigPage.Surface;
  lblData.Caption := 'Data Directory (Where configuration and logs are stored):';
  lblData.Top := ServiceNameEdit.Top + ServiceNameEdit.Height + ScaleY(20);
  lblData.Left := 0;
  lblData.Width := ConfigPage.SurfaceWidth;

  btnBrowse := TButton.Create(ConfigPage);
  btnBrowse.Parent := ConfigPage.Surface;
  btnBrowse.Caption := 'Browse...';
  btnBrowse.Width := ScaleX(75);
  btnBrowse.Height := ScaleY(23);
  btnBrowse.Left := ConfigPage.SurfaceWidth - btnBrowse.Width; // Align right
  btnBrowse.Top := lblData.Top + lblData.Height + ScaleY(8);
  btnBrowse.OnClick := @OnBrowseButtonClick;

  DataDirEdit := TNewEdit.Create(ConfigPage);
  DataDirEdit.Parent := ConfigPage.Surface;
  DataDirEdit.Text := 'C:\OIBusData'; // Default Value
  DataDirEdit.Top := btnBrowse.Top;
  DataDirEdit.Left := 0;
  DataDirEdit.Width := ConfigPage.SurfaceWidth - btnBrowse.Width - ScaleX(10);

  // 3. Service account of a new service. An existing one keeps its account unless moved on purpose (see NextButtonClick)
  VirtualAccountCheckBox := TNewCheckBox.Create(ConfigPage);
  VirtualAccountCheckBox.Parent := ConfigPage.Surface;
  VirtualAccountCheckBox.Caption := 'Run the service under its own virtual account (recommended)';
  VirtualAccountCheckBox.Checked := True;
  VirtualAccountCheckBox.Top := DataDirEdit.Top + DataDirEdit.Height + ScaleY(20);
  VirtualAccountCheckBox.Left := 0;
  VirtualAccountCheckBox.Width := ConfigPage.SurfaceWidth;
  FinalVirtualAccount := True;

  lblAccount := TNewStaticText.Create(ConfigPage);
  lblAccount.Parent := ConfigPage.Surface;
  lblAccount.Caption := 'NT SERVICE\<service name> only gets the data directory and the installation folder. Uncheck it to ' +
    'run the service as LocalSystem, for the connectors needing it (local OPC Classic servers allowing only SYSTEM and ' +
    'the administrators).';
  lblAccount.WordWrap := True;
  lblAccount.AutoSize := False;
  lblAccount.Top := VirtualAccountCheckBox.Top + VirtualAccountCheckBox.Height + ScaleY(4);
  lblAccount.Left := ScaleX(16);
  lblAccount.Width := ConfigPage.SurfaceWidth - ScaleX(16);
  lblAccount.Height := ScaleY(42);

  // Create Admin Credentials Page
  AdminPage := CreateCustomPage(ConfigPage.ID, 'Admin Credentials', 'Set the initial admin username, password, port and protocol');

  lblAdminUser := TNewStaticText.Create(AdminPage);
  lblAdminUser.Parent := AdminPage.Surface;
  lblAdminUser.Caption := 'Admin username (default: admin):';
  lblAdminUser.Top := 0;
  lblAdminUser.Left := 0;
  lblAdminUser.Width := AdminPage.SurfaceWidth;

  AdminUsernameEdit := TNewEdit.Create(AdminPage);
  AdminUsernameEdit.Parent := AdminPage.Surface;
  AdminUsernameEdit.Text := 'admin';
  AdminUsernameEdit.Top := lblAdminUser.Top + lblAdminUser.Height + ScaleY(8);
  AdminUsernameEdit.Left := 0;
  AdminUsernameEdit.Width := AdminPage.SurfaceWidth;

  lblAdminPass := TNewStaticText.Create(AdminPage);
  lblAdminPass.Parent := AdminPage.Surface;
  lblAdminPass.Caption := 'Admin password (default: pass):';
  lblAdminPass.Top := AdminUsernameEdit.Top + AdminUsernameEdit.Height + ScaleY(20);
  lblAdminPass.Left := 0;
  lblAdminPass.Width := AdminPage.SurfaceWidth;

  AdminPasswordEdit := TNewEdit.Create(AdminPage);
  AdminPasswordEdit.Parent := AdminPage.Surface;
  AdminPasswordEdit.PasswordChar := '*';
  AdminPasswordEdit.Text := 'pass';
  AdminPasswordEdit.Top := lblAdminPass.Top + lblAdminPass.Height + ScaleY(8);
  AdminPasswordEdit.Left := 0;
  AdminPasswordEdit.Width := AdminPage.SurfaceWidth;

  lblPort := TNewStaticText.Create(AdminPage);
  lblPort.Parent := AdminPage.Surface;
  lblPort.Caption := 'Port OIBus will listen on (default: 2223):';
  lblPort.Top := AdminPasswordEdit.Top + AdminPasswordEdit.Height + ScaleY(20);
  lblPort.Left := 0;
  lblPort.Width := AdminPage.SurfaceWidth;

  PortEdit := TNewEdit.Create(AdminPage);
  PortEdit.Parent := AdminPage.Surface;
  PortEdit.Text := '2223';
  PortEdit.Top := lblPort.Top + lblPort.Height + ScaleY(8);
  PortEdit.Left := 0;
  PortEdit.Width := AdminPage.SurfaceWidth;

  // A new OIBus serves HTTPS with a self-signed certificate it generates at its first start
  HttpsCheckBox := TNewCheckBox.Create(AdminPage);
  HttpsCheckBox.Parent := AdminPage.Surface;
  HttpsCheckBox.Caption := 'Serve the web interface over HTTPS (self-signed certificate)';
  HttpsCheckBox.Checked := True;
  HttpsCheckBox.Top := PortEdit.Top + PortEdit.Height + ScaleY(16);
  HttpsCheckBox.Left := 0;
  HttpsCheckBox.Width := AdminPage.SurfaceWidth;
  FinalHttps := True;
end;

// Gives a value to the programs Setup runs: the options of the init file are given to OIBus through its environment, so
// that no character of the password needs escaping
function SetEnvironmentVariable(lpName: String; lpValue: String): BOOL;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

// A folder or file as an argument: a trailing backslash would escape its closing quote
function QuotedPath(const Path: String): String;
begin
  Result := RemoveBackslashUnlessRoot(Path);
  if Result[Length(Result)] = '\' then
    Result := Result + '.';
  Result := '"' + Result + '"';
end;

function IsValidPort(const S: String): Boolean;
var
  I: Integer;
begin
  Result := (Length(S) > 0) and (Length(S) <= 5);
  if not Result then Exit;
  for I := 1 to Length(S) do
    if (S[I] < '0') or (S[I] > '9') then
    begin
      Result := False;
      Exit;
    end;
  Result := (StrToInt(S) >= 1) and (StrToInt(S) <= 65535);
end;

// Hide the AdminPage when upgrading over an existing database.
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if (PageID = AdminPage.ID) and ConfExists and not OverwriteConfig then
    Result := True;
end;

// --- Validation & Overwrite Check ---

function NextButtonClick(CurPageID: Integer): Boolean;
var
  SettingsFile: string;
  ConflictOwner: string;
begin
  Result := True;

  if (CurPageID = ConfigPage.ID) then
  begin
    // 1. Capture values, forgetting what was found for a data directory chosen before going Back
    FinalServiceName := ServiceNameEdit.Text;
    FinalDataDir := DataDirEdit.Text;
    FinalVirtualAccount := VirtualAccountCheckBox.Checked;
    FinalKeepAccount := False;
    FinalCurrentAccount := '';
    ConfExists := False;
    OverwriteConfig := False;

    // 2. Validation
    if Length(FinalServiceName) = 0 then
    begin
      SuppressibleMsgBox('You must enter a Service Name.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    if not IsValidServiceName(FinalServiceName) then
    begin
      SuppressibleMsgBox('The service name may only contain letters, digits, spaces, dots, hyphens and underscores.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    if Length(FinalDataDir) = 0 then
    begin
      SuppressibleMsgBox('You must enter a Data Directory.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    // A literal " could break out of the quoted arguments it is later embedded in (nssm
    // AppParameters, go.bat) - and it is not a legal Windows path character anyway, so
    // rejecting it costs nothing legitimate.
    if Pos('"', FinalDataDir) > 0 then
    begin
      SuppressibleMsgBox('The data directory must not contain a " character.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    // 3. Each instance must have its own data directory: reject one already claimed by a
    // DIFFERENT instance outright, before the generic "found a config, reuse it?" prompt
    // below gets a chance to offer reusing data that actually belongs to another service.
    if FindConflictingInstance('DataDir', FinalDataDir, FinalServiceName, ConflictOwner) then
    begin
      SuppressibleMsgBox('The data directory "' + FinalDataDir + '" is already used by another OIBus instance ("' + ConflictOwner + '").' + #13#10 +
             'Each OIBus instance must have its own data directory. Please choose a different one.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;

    // 4. Overwrite Check
    SettingsFile := AddBackslash(FinalDataDir) + 'oibus.db';
    if FileExists(SettingsFile) then
    begin
      ConfExists := True;
      if SuppressibleMsgBox('A configuration file was found at ' + FinalDataDir + '. Do you want to use it?', mbInformation, MB_YESNO, IDYES) = IDNO then
      begin
        if SuppressibleMsgBox('WARNING: Overwriting the current setup will delete all credentials, logs and data.' + #13#10 + 'Are you sure you want to proceed?', mbInformation, MB_YESNO, IDNO) = IDNO then
          OverwriteConfig := False
        else
          OverwriteConfig := True
      end
      else
        OverwriteConfig := False;
    end;

    // 5. An existing instance keeps its account: its connectors may need files that only this account reaches. Moving it
    // to its virtual account is asked, No by default (and so in a silent installation).
    if FinalVirtualAccount and RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Services\' + FinalServiceName, 'ObjectName', FinalCurrentAccount) then
      if CompareText(FinalCurrentAccount, 'NT SERVICE\' + FinalServiceName) <> 0 then
        if SuppressibleMsgBox('The service "' + FinalServiceName + '" runs as ' + FinalCurrentAccount + '. Run it under its virtual account NT SERVICE\' + FinalServiceName + ' from now on?' + #13#10#13#10 +
               'Its connectors must then reach the files they use outside the data directory (Folder Scanner, File Writer, local OPC Classic servers...) with that account. Answer No to keep ' + FinalCurrentAccount + '.',
               mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDNO then
          FinalKeepAccount := True;

    // 6. Suggest an install folder that won't collide with another instance. The default
    // service name keeps the classic path (clean upgrade story); any custom name gets its
    // own suffixed folder so multiple instances never end up sharing one {app}. This is
    // only a suggestion on the upcoming Select Destination Directory page - still editable,
    // and still re-checked for conflicts when that page is left (see below).
    if CompareText(FinalServiceName, 'OIBus') = 0 then
      WizardForm.DirEdit.Text := ExpandConstant('{autopf}') + '\OIBus'
    else
      WizardForm.DirEdit.Text := ExpandConstant('{autopf}') + '\OIBus - ' + SanitizeDirName(FinalServiceName);
  end;

  if (CurPageID = wpSelectDir) then
  begin
    // Each instance must have its own binaries folder: reject one already claimed by a
    // DIFFERENT instance. Reinstalling/upgrading the SAME instance into its own existing
    // folder is fine (FindConflictingInstance ignores the entry matching FinalServiceName).
    if FindConflictingInstance('AppDir', ExpandConstant('{app}'), FinalServiceName, ConflictOwner) then
    begin
      SuppressibleMsgBox('The folder "' + ExpandConstant('{app}') + '" is already used by another OIBus instance ("' + ConflictOwner + '").' + #13#10 +
             'Each OIBus instance must have its own installation folder. Please choose a different one.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
  end;

  if (CurPageID = AdminPage.ID) then
  begin
    FinalAdminUsername := AdminUsernameEdit.Text;
    if Length(FinalAdminUsername) = 0 then FinalAdminUsername := 'admin';
    FinalAdminPassword := AdminPasswordEdit.Text;
    if Length(FinalAdminPassword) = 0 then FinalAdminPassword := 'pass';
    // As OIBus checks them: the default password is kept, and must be changed at the first sign-in
    if Length(FinalAdminUsername) < 4 then
    begin
      SuppressibleMsgBox('The admin username must have at least 4 characters.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
    if (FinalAdminPassword <> 'pass') and ((Length(FinalAdminPassword) < 8) or (Length(FinalAdminPassword) > 128)) then
    begin
      SuppressibleMsgBox('The admin password must have from 8 to 128 characters (or be left to the default one, to change at the first sign-in).', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
    FinalPort := Trim(PortEdit.Text);
    if Length(FinalPort) = 0 then FinalPort := '2223';
    // OIBus refuses an init file with an invalid port, admin credentials included
    if not IsValidPort(FinalPort) then
    begin
      SuppressibleMsgBox('The port must be a number between 1 and 65535.', mbError, MB_OK, IDOK);
      Result := False;
      Exit;
    end;
    FinalPort := IntToStr(StrToInt(FinalPort));
    FinalHttps := HttpsCheckBox.Checked;
  end;
end;

// --- Installation Logic ---

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
var
  S: String;
begin
  S := '';

  // Add standard Destination Directory info
  if MemoDirInfo <> '' then
    S := S + MemoDirInfo + NewLine + NewLine;

  // Add our Custom Service Configuration info
  S := S + 'Service Configuration:' + NewLine;
  S := S + Space + 'Service Name: ' + FinalServiceName + NewLine;
  S := S + Space + 'Data Directory: ' + FinalDataDir + NewLine;
  if FinalKeepAccount then
    S := S + Space + 'Service Account: ' + FinalCurrentAccount + ' (kept)' + NewLine
  else if FinalVirtualAccount then
    S := S + Space + 'Service Account: NT SERVICE\' + FinalServiceName + NewLine
  else
    S := S + Space + 'Service Account: LocalSystem' + NewLine;
  S := S + Space + 'Admin Username: ' + FinalAdminUsername + NewLine;
  S := S + Space + 'Port: ' + FinalPort + NewLine;
  if FinalHttps then
    S := S + Space + 'Protocol: HTTPS' + NewLine
  else
    S := S + Space + 'Protocol: HTTP' + NewLine;

  Result := S;
end;

// The launcher installs the updates in the installation folder. The virtual account may create files and folders there
// (the downloaded update, update.json), and change what it created (CREATOR OWNER), but not the files administrators
// run (go.bat, nssm.exe, the uninstaller): no inherited right on the folder. It may change the binaries, the launcher
// and the update and backup folders.
function GrantUpdateRights(const AppDir, Account: String): Boolean;
var
  ErrorMsg, Dir: String;
  Names: TArrayOfString;
  I: Integer;
begin
  Result := RunCmd('icacls.exe', '"' + RemoveBackslashUnlessRoot(AppDir) + '" /grant "' + Account + ':(RX,WD,AD)" *S-1-3-0:(OI)(CI)(IO)M', '', ErrorMsg);
  SetArrayLength(Names, 3);
  Names[0] := 'binaries';
  Names[1] := 'update';
  Names[2] := 'backup';
  for I := 0 to GetArrayLength(Names) - 1 do
  begin
    Dir := AddBackslash(AppDir) + Names[I];
    if not DirExists(Dir) then ForceDirectories(Dir);
    if not RunCmd('icacls.exe', '"' + Dir + '" /grant "' + Account + ':(OI)(CI)M"', '', ErrorMsg) then Result := False;
  end;
  SetArrayLength(Names, 3);
  Names[0] := 'oibus-launcher.exe';
  Names[1] := 'oibus-launcher_backup.exe';
  Names[2] := 'update.json';
  for I := 0 to GetArrayLength(Names) - 1 do
    if FileExists(AddBackslash(AppDir) + Names[I]) then
      if not RunCmd('icacls.exe', '"' + AddBackslash(AppDir) + Names[I] + '" /grant "' + Account + ':M"', '', ErrorMsg) then Result := False;
end;

// Runs the service under its virtual account NT SERVICE\<service name>, which only gets the data directory and what the
// launcher changes to install the updates: a flaw in OIBus does not give the rights of LocalSystem on the machine.
// Unchecked, the service runs as LocalSystem.
function ConfigureServiceAccount(const AppDir: String): Boolean;
var
  Account, ErrorMsg: String;
begin
  Result := True;
  if FinalKeepAccount then
  begin
    // A kept account other than LocalSystem must reach the data directory, even a new one restricted to LocalSystem and
    // the administrators (.\user is a local account, which icacls names COMPUTER\user)
    if CompareText(FinalCurrentAccount, 'LocalSystem') = 0 then Exit;
    Account := FinalCurrentAccount;
    if Copy(Account, 1, 2) = '.\' then
      Account := GetComputerNameString + '\' + Copy(Account, 3, Length(Account) - 2);
    if not RunCmd('icacls.exe', '"' + RemoveBackslashUnlessRoot(FinalDataDir) + '" /grant "' + Account + ':(OI)(CI)F"', '', ErrorMsg) then
      SuppressibleMsgBox('Warning: ' + Account + ' could not be given the data directory "' + FinalDataDir + '" (' + ErrorMsg + '). Give it full control in its security properties.', mbError, MB_OK, IDOK);
    Exit;
  end;
  if not FinalVirtualAccount then
  begin
    Result := ExecCmd('sc.exe', 'config "' + FinalServiceName + '" obj= LocalSystem', AppDir);
    Exit;
  end;
  Account := 'NT SERVICE\' + FinalServiceName;
  Result := ExecCmd('sc.exe', 'config "' + FinalServiceName + '" obj= "' + Account + '"', AppDir);
  if not Result then Exit;
  if not RunCmd('icacls.exe', '"' + RemoveBackslashUnlessRoot(FinalDataDir) + '" /grant "' + Account + ':(OI)(CI)F"', '', ErrorMsg) then
    SuppressibleMsgBox('Warning: ' + Account + ' could not be given the data directory "' + FinalDataDir + '" (' + ErrorMsg + '). Give it full control in its security properties.', mbError, MB_OK, IDOK);
  if not GrantUpdateRights(AppDir, Account) then
    SuppressibleMsgBox('Warning: ' + Account + ' could not be given the rights to install the updates in "' + AppDir + '". See the setup log.', mbError, MB_OK, IDOK);
end;

function InstallProgram(): Boolean;
var
  LogPath, AppDir, NssmPath, LauncherPath, ErrorMsg, State: string;
begin
  Result := False;
  AppDir := ExpandConstant('{app}');
  NssmPath := AppDir + '\nssm.exe';
  LauncherPath := AppDir + '\oibus-launcher.exe';
  LogPath := AppDir + '\install.log';

  SaveStringToFile(LogPath, '{#MyDateTime}' + #13#10, True);

  // 1. Install Service with Dynamic Name. On upgrade the service already exists (stopped in
  // PrepareToInstall) and is only reconfigured below: deleting and recreating it fails when
  // anything holds a handle on it (e.g. an open services.msc), as it then stays "marked for
  // deletion" until that handle is closed. Just repoint an existing service to this folder's
  // nssm.exe in case the instance was reinstalled in a different location.
  if ServiceExists(FinalServiceName) then
    ExecCmd('sc.exe', 'config "' + FinalServiceName + '" binPath= "\"' + NssmPath + '\""', AppDir)
  else if not ExecCmd(NssmPath, 'install "' + FinalServiceName + '" "' + LauncherPath + '" "--config ""' + FinalDataDir + '"""', AppDir) then Exit;

  // 2. Configure Service
  ExecCmd(NssmPath, 'set "' + FinalServiceName + '" DisplayName "' + FinalServiceName + ' (OIBus Collector)"', AppDir);
  if not ExecCmd(NssmPath, 'set "' + FinalServiceName + '" Application "' + LauncherPath + '"', AppDir) then Exit;
  if not ExecCmd(NssmPath, 'set "' + FinalServiceName + '" AppParameters "--config ""' + FinalDataDir + '"""', AppDir) then Exit;
  if not ExecCmd(NssmPath, 'set "' + FinalServiceName + '" AppDirectory "' + AppDir + '"', AppDir) then Exit;

  ExecCmd(NssmPath, 'set "' + FinalServiceName + '" AppNoConsole 1', AppDir);
  if not ConfigureServiceAccount(AppDir) then Exit;

  // An init file given with /INITFILE= that could not be written is applied by running Setup again once fixed: started,
  // OIBus would create its configuration, and the init file is only applied to a new OIBus
  if InitFileFailed and (InitFilePath <> '') then
  begin
    Result := True;
    Exit;
  end;

  // 3. Start Service. The nssm exit code is not trusted (see WaitForServiceRunning): only
  // the actual service state decides whether to warn.
  RunCmd(NssmPath, 'start "' + FinalServiceName + '"', AppDir, ErrorMsg);
  if not WaitForServiceRunning(FinalServiceName, State) then
  begin
    if State = '' then State := 'not found';
    SuppressibleMsgBox('Warning: The OIBus service failed to start automatically (state: ' + State + '). Please try starting it from Windows Services.', mbError, MB_OK, IDOK);
  end;

  Result := True;
end;

function CreateLauncherFile: Boolean;
var
  FileContent: string;
  AppDir: string;
begin
  AppDir := ExpandConstant('{app}');
  FileContent := '@echo off' + #13#10
        + 'echo Stopping ' + FinalServiceName + ' service...' + #13#10
        + '"' + AppDir + '\nssm.exe" stop "' + FinalServiceName + '"' + #13#10
        + '"' + AppDir + '\oibus-launcher.exe" --config "' + FinalDataDir + '"' + #13#10
        + 'pause';
  Result := SaveStringToFile(AppDir + '\go.bat', FileContent, False);
end;

procedure DeleteDataFolder(const DataDir, Name: String);
begin
  if DirExists(AddBackslash(DataDir) + Name) then DelTree(AddBackslash(DataDir) + Name, True, True, True);
end;

procedure DeleteDataFile(const DataDir, Name: String);
begin
  if FileExists(AddBackslash(DataDir) + Name) then DeleteFile(AddBackslash(DataDir) + Name);
end;

// The Windows drivers (OLE DB, OPC Classic, PI) extract their helper executable from the OIBus binary into binaries\helpers,
// removed with the binaries, or into the data folder when the account of the service cannot write there: program files
// rather than data, removed on uninstall even when the data is kept.
procedure DeleteHelpersDir(const DataDir: String);
begin
  DeleteDataFolder(DataDir, 'helpers');
end;

function DeleteDataDir(DirToDelete: string): Boolean;
begin
    // cache/, error/ and archive/ are independent top-level folders (error/archive are NOT
    // nested under cache/) - each south/north connector gets its own subfolder under all
    // three. logs/ already bundles both logs.db and metrics.db, and cache.db lives inside
    // cache/, so deleting the folders below also removes those database files. certs/ only
    // remains in a data folder of a version older than 4.0.
    DeleteDataFolder(DirToDelete, 'cache');
    DeleteDataFolder(DirToDelete, 'logs');
    DeleteDataFolder(DirToDelete, 'certs');
    DeleteDataFolder(DirToDelete, 'error');
    DeleteDataFolder(DirToDelete, 'archive');
    DeleteHelpersDir(DirToDelete);
    DeleteDataFile(DirToDelete, 'oibus.db');
    DeleteDataFile(DirToDelete, 'crypto.db');
    // The rollback journals an interrupted write leaves next to the databases
    DeleteDataFile(DirToDelete, 'oibus.db-journal');
    DeleteDataFile(DirToDelete, 'crypto.db-journal');
    // The init file not applied yet (or kept for the registration), and the part of it that could not be applied: both
    // may hold secrets. When the configuration is replaced, the init file given to the installer is kept if it is the one
    // of the data dir: --prepareInit reads it next (InitFilePath is empty when uninstalling).
    if CompareText(ExpandFileName(AddBackslash(DirToDelete) + 'oibus.init.json'), InitFilePath) <> 0 then
      DeleteDataFile(DirToDelete, 'oibus.init.json');
    DeleteDataFile(DirToDelete, 'oibus.init.failed.json');
    Result := True;
end;

// Restricts a new data directory to LocalSystem and the administrators: it holds the configuration, the key of the
// secrets and the private key of OIBus. The inherited permissions (such as the read access of the users) are removed.
// Well-known SIDs, so that it also works on a localized Windows. The virtual account of the service is added once the
// service exists (ConfigureServiceAccount).
function RestrictDataDir(const Dir: String): Boolean;
var
  ErrorMsg: String;
begin
  Result := RunCmd('icacls.exe', '"' + RemoveBackslashUnlessRoot(Dir) + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F', '', ErrorMsg);
end;

function CreateDataDir: Boolean;
begin
  Result := True;
  if (OverwriteConfig and DirExists(FinalDataDir)) then
  begin
     DeleteDataDir(FinalDataDir);
  end;

  // Only a data directory created here is restricted: the permissions of an existing one are left to the administrator
  if not DirExists(FinalDataDir) then
  begin
    if not ForceDirectories(FinalDataDir) then
      Result := False
    else if not RestrictDataDir(FinalDataDir) then
      SuppressibleMsgBox('Warning: the access to the data directory "' + FinalDataDir + '" could not be restricted to the administrators. Restrict it in its security properties.', mbError, MB_OK, IDOK);
  end;
end;

// --- Step Change Events ---

// Runs before Setup copies any file (and before its own files-in-use check): every OIBus
// process running from {app} must be gone by then, or its files cannot be replaced.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Names, WasRunning: TStringList;
  I: Integer;
begin
  if ServicesToRestart = nil then
    ServicesToRestart := TStringList.Create;
  ServicesToRestart.Clear;

  Names := TStringList.Create;
  WasRunning := TStringList.Create;
  try
    // The service being installed, wherever it currently runs from, plus (added by
    // StopOIBusInFolder) any other instance still sharing this install folder.
    Names.Add(FinalServiceName);
    Result := StopOIBusInFolder(ExpandConstant('{app}'), Names, WasRunning);
    for I := 0 to WasRunning.Count - 1 do
      if CompareText(WasRunning[I], FinalServiceName) <> 0 then
        ServicesToRestart.Add(WasRunning[I]);
  finally
    Names.Free;
    WasRunning.Free;
  end;

  if Result <> '' then
    Result := Result + #13#10#13#10 + 'Stop the OIBus services and processes running from this folder, then run Setup again.';
end;

// Has OIBus write the init file of a new OIBus in its data folder, applied at its first start: the file given with
// /INITFILE= (or its template) with the choices made in Setup. OIBus checks it, and writes nothing in a data folder that
// already has a configuration.
function PrepareInitFile(): Boolean;
var
  Params, ErrorMsg: String;
begin
  SetEnvironmentVariable('ENGINE_NAME', FinalServiceName);
  SetEnvironmentVariable('DEFAULT_PORT', FinalPort);
  if FinalHttps then
    SetEnvironmentVariable('DEFAULT_HTTPS', 'true')
  else
    SetEnvironmentVariable('DEFAULT_HTTPS', 'false');
  SetEnvironmentVariable('ADMIN_USERNAME', FinalAdminUsername);
  // The default password is the one OIBus sets itself, and requires to change at the first sign-in
  if FinalAdminPassword = 'pass' then
    SetEnvironmentVariable('ADMIN_PASSWORD', '')
  else
    SetEnvironmentVariable('ADMIN_PASSWORD', FinalAdminPassword);
  SetEnvironmentVariable('ADMIN_USERNAME_FILE', '');
  SetEnvironmentVariable('ADMIN_PASSWORD_FILE', '');

  Params := '--config ' + QuotedPath(FinalDataDir) + ' --prepareInit';
  if InitFilePath <> '' then
    Params := Params + ' ' + QuotedPath(InitFilePath);
  Result := RunCmd(ExpandConstant('{app}\binaries\oibus.exe'), Params, ExpandConstant('{app}'), ErrorMsg);
  InitFileFailed := not Result;

  // The password stays in the environment of Setup no longer than needed
  SetEnvironmentVariable('ADMIN_PASSWORD', '');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  I, ResultCode: Integer;
  ErrorMsg: String;
begin
  if CurStep = ssPostInstall then
  begin
    // Record this service name in the shared manifest for the Uninstaller. The binaries
    // folder is shared across instances, so we APPEND (deduplicated) rather than overwrite:
    // the uninstaller needs to know about every instance that depends on these files, not
    // just the one that happened to be installed most recently.
    AddServiceNameToManifest(FinalServiceName);

    if not CreateDataDir then
      SuppressibleMsgBox('ERROR : OIBus data directory Setup failed.', mbCriticalError, MB_OK, IDOK)
    else begin
      if not PrepareInitFile() then
      begin
        if InitFilePath <> '' then
          ErrorMsg := 'ERROR: The init file "' + InitFilePath + '" could not be written: the OIBus service is not started.' + #13#10 +
            'Run "binaries\oibus.exe --config ' + QuotedPath(FinalDataDir) + ' --prepareInit ' + QuotedPath(InitFilePath) +
            '" in a console to see why, fix the file and run Setup again.'
        else
          ErrorMsg := 'ERROR: The init file of OIBus could not be written: OIBus starts with its default configuration.' + #13#10 +
            'Run "binaries\oibus.exe --config ' + QuotedPath(FinalDataDir) + ' --prepareInit" in a console to see why.';
        Log(ErrorMsg);
        SuppressibleMsgBox(ErrorMsg, mbError, MB_OK, IDOK);
      end;

      if not CreateLauncherFile() then
        SuppressibleMsgBox('ERROR : Launcher file creation failed', mbCriticalError, MB_OK, IDOK)
      else if not InstallProgram() then
        SuppressibleMsgBox('ERROR : Installation has failed', mbCriticalError, MB_OK, IDOK);
    end;

    // Other instances sharing this (legacy) install folder had to be stopped as well
    if ServicesToRestart <> nil then
      for I := 0 to ServicesToRestart.Count - 1 do
        Exec('sc.exe', 'start "' + ServicesToRestart[I] + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;

// --- Uninstallation Logic ---

// Warn upfront (before anything is touched) when this install folder is shared by more
// than one service instance, since uninstalling removes the binaries ALL of them depend
// on. Gives the user a chance to back out if they only meant to remove one instance.
function InitializeUninstall(): Boolean;
var
  Names: TStringList;
  Msg: String;
  I: Integer;
begin
  Result := True;
  Names := TStringList.Create;
  try
    LoadServiceManifest(Names);
    if Names.Count > 1 then
    begin
      Msg := 'This OIBus installation folder is shared by multiple service instances:' + #13#10#13#10;
      for I := 0 to Names.Count - 1 do
        Msg := Msg + '   - ' + Names[I] + #13#10;
      Msg := Msg + #13#10 + 'Uninstalling removes the program files shared by ALL of them: every ' +
        'instance listed above will be stopped and deleted. Continue?';
      if SuppressibleMsgBox(Msg, mbConfirmation, MB_YESNO, IDYES) = IDNO then
        Result := False;
    end;
  finally
    Names.Free;
  end;
end;

// nssm registers itself as the "nssm" event source of the Application log, pointing to the nssm.exe run as an
// administrator last. When it is the one of this folder, about to be deleted, the source points to the nssm.exe of another
// OIBus instance left, else is removed: another nssm run as an administrator registers it again.
procedure RemoveNssmEventSource(Uninstalled: TStringList);
var
  MessageFile, OtherAppDir: String;
  Instances: TArrayOfString;
  I: Integer;
begin
  if not RegQueryStringValue(HKLM, NssmEventSourceRegKey, 'EventMessageFile', MessageFile) then Exit;
  if CompareText(MessageFile, ExpandConstant('{app}\nssm.exe')) <> 0 then Exit;
  if RegGetSubkeyNames(HKLM, InstancesRegKey, Instances) then
    for I := 0 to GetArrayLength(Instances) - 1 do
    begin
      if Uninstalled.IndexOf(Instances[I]) <> -1 then Continue;
      OtherAppDir := '';
      if not RegQueryStringValue(HKLM, InstancesRegKey + '\' + Instances[I], 'AppDir', OtherAppDir) then Continue;
      if CompareText(RemoveBackslashUnlessRoot(OtherAppDir), RemoveBackslashUnlessRoot(ExpandConstant('{app}'))) = 0 then Continue;
      if FileExists(AddBackslash(OtherAppDir) + 'nssm.exe') then
      begin
        RegWriteExpandStringValue(HKLM, NssmEventSourceRegKey, 'EventMessageFile', AddBackslash(OtherAppDir) + 'nssm.exe');
        Exit;
      end;
    end;
  RegDeleteKeyIncludingSubkeys(HKLM, NssmEventSourceRegKey);
end;

procedure CurUninstallStepChanged(RunStep: TUninstallStep);
var
  DirToDelete, SvcName, StopError: string;
  Names, WasRunning: TStringList;
  I: Integer;
begin
  if RunStep = usUninstall then
  begin
    Names := TStringList.Create;
    WasRunning := TStringList.Create;
    try
      LoadServiceManifest(Names);

      // 1. Stop every instance first: neither the program files nor the data folders can be
      // deleted while OIBus still runs.
      StopError := StopOIBusInFolder(ExpandConstant('{app}'), Names, WasRunning);
      if StopError <> '' then
        SuppressibleMsgBox(StopError + #13#10 + 'Some files may not be removed.', mbError, MB_OK, IDOK);

      for I := 0 to Names.Count - 1 do
      begin
        SvcName := Trim(Names[I]);
        if Length(SvcName) = 0 then Continue;

        // 2. Data Removal: the data dir is looked up in the specific registry key for this service. The helpers are
        // removed whatever the answer.
        if RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Services\' + SvcName, 'DataDir', DirToDelete) then
        begin
          DeleteHelpersDir(DirToDelete);
          if SuppressibleMsgBox('Do you wish to remove all data for service "' + SvcName + '" (cache, logs...)?', mbInformation, MB_YESNO, IDNO) = IDYES then
          begin
            DeleteDataDir(DirToDelete);
            RemoveDir(DirToDelete);
          end;
        end;

        // 3. Delete Service (the manifest may list one that no longer exists, see LoadServiceManifest)
        if ServiceExists(SvcName) then
          ExecCmd('sc.exe', 'delete "' + SvcName + '"', '');
      end;

      // 4. The event source of nssm, before nssm.exe is deleted
      RemoveNssmEventSource(Names);
    finally
      Names.Free;
      WasRunning.Free;
    end;
  end;
end;