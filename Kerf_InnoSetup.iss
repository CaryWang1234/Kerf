; ─────────────────────────────────────────────────────────────
; Kerf Windows 安装程序（Inno Setup 7）
; 编译：ISCC Kerf_InnoSetup.iss（或运行 pnpm package）
; 带版本编译：ISCC /DMyAppVersion=0.1.0 Kerf_InnoSetup.iss
; ─────────────────────────────────────────────────────────────

#define MyAppName "Kerf"
; 版本号由 scripts/package-desktop.mjs 从 package.json 注入；单独编译时用下方默认值。
#ifdef MyAppVersion
#else
  #define MyAppVersion "0.1.0"
#endif
#define MyAppVerDashPos Pos("-", MyAppVersion)
#if MyAppVerDashPos > 0
  #define MyAppNumericVersion Copy(MyAppVersion, 1, MyAppVerDashPos - 1)
#else
  #define MyAppNumericVersion MyAppVersion
#endif
#define MyAppPublisher "Kerf"
#define MyAppExeName "Kerf.exe"
#define MyAppSourceDir "dist\Kerf"
; WebView2 运行时注册表 GUID（pywebview 依赖）
#define WebView2ClientGuid "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

[Setup]
AppId={{7C0A4E2B-8D3F-4A61-9F5E-2B8D6C1A7E94}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppComments=3D 打印工作台 / 3D printing workbench
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
; 固定按当前用户安装：运行时数据写在 {app}\data，需要可写目录。
PrivilegesRequired=lowest
; Windows 10 及以上（WebView2 要求）
MinVersion=10.0
#ifdef MyOutputDir
  OutputDir={#MyOutputDir}
#else
  OutputDir=installer
#endif
OutputBaseFilename=Kerf-Setup-{#MyAppVersion}
SetupIconFile=assets\kerf.ico
SetupMutex=KerfSetupMutex
SetupLogging=yes
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#MyAppNumericVersion}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} 安装程序 Installer
VersionInfoProductName={#MyAppName}
VersionInfoCopyright=Copyright (c) {#MyAppPublisher}

[Languages]
Name: "chinesesimp"; MessagesFile: "installer\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
TaskDesktop=Create a desktop shortcut
TaskKeepData=Keep user data when uninstall
GroupShortcuts=Additional shortcuts:
GroupUninstall=Uninstall behavior:
LaunchApp=Launch {#MyAppName}
UninstallApp=Uninstall {#MyAppName}
WebView2Msg=Microsoft Edge WebView2 runtime was not detected.%n%nThe Kerf desktop window depends on it; the UI may fail to display without it.%n%nOpen the official Microsoft download page? (You can also install it later.)
UninstallDataMsg=Delete user data (AI sessions, settings, meshes) as well?%n%nChoose ""No"" to keep the data and continue after reinstalling.

chinesesimp.TaskDesktop=创建桌面快捷方式
chinesesimp.TaskKeepData=卸载时保留用户数据（AI 会话 / 设置 / 网格缓存）
chinesesimp.GroupShortcuts=附加快捷方式：
chinesesimp.GroupUninstall=卸载行为：
chinesesimp.LaunchApp=启动 {#MyAppName}
chinesesimp.UninstallApp=卸载 {#MyAppName}
chinesesimp.WebView2Msg=未检测到 Microsoft Edge WebView2 运行时。%n%nKerf 桌面窗口依赖该组件，缺少时可能无法显示界面。%n%n是否打开微软官方下载页面？（也可稍后自行安装）
chinesesimp.UninstallDataMsg=是否同时删除用户数据（AI 会话、设置、网格缓存）？%n%n选择“否”将保留数据，重新安装后可继续使用。

[Tasks]
Name: "desktopicon"; Description: "{cm:TaskDesktop}"; GroupDescription: "{cm:GroupShortcuts}"; Flags: checkedonce
Name: "userdata"; Description: "{cm:TaskKeepData}"; GroupDescription: "{cm:GroupUninstall}"; Flags: checkedonce

[Registry]
; “卸载时保留用户数据”标记（卸载程序读取后在卸载过程中删除）
Root: HKCU; Subkey: "Software\Kerf"; \
    ValueName: "KeepUserData"; ValueType: dword; ValueData: "1"; \
    Flags: uninsdeletevalue; Tasks: userdata

[Dirs]
Name: "{app}\data"; Flags: uninsneveruninstall
Name: "{app}\data\webview_profile"; Flags: uninsneveruninstall

[Files]
Source: "{#MyAppSourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "data\*,*.log"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{group}\{cm:UninstallApp}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchApp}"; Flags: nowait postinstall skipifsilent shellexec

[InstallDelete]
; 清理旧版本 PyInstaller 产物，避免残留
Type: filesandordirs; Name: "{app}\_internal"

[Code]
function IsWebView2Installed: Boolean;
var
  Version: String;
begin
  Result :=
    RegQueryStringValue(HKLM,
      'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{#WebView2ClientGuid}',
      'pv', Version) and (Version <> '')
    or
    RegQueryStringValue(HKCU,
      'SOFTWARE\Microsoft\EdgeUpdate\Clients\{#WebView2ClientGuid}',
      'pv', Version) and (Version <> '');
end;

function InitializeSetup: Boolean;
var
  ErrorCode: Integer;
begin
  Result := True;
  if not IsWebView2Installed then
  begin
    if MsgBox(ExpandConstant('{cm:WebView2Msg}'),
      mbConfirmation, MB_YESNO) = IDYES then
    begin
      ShellExec('open', 'https://developer.microsoft.com/microsoft-edge/webview2/',
        '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
    end;
  end;
end;

var
  KeepUserData: Boolean;

function InitializeUninstall: Boolean;
var
  Value: DWord;
begin
  Result := True;
  KeepUserData :=
    RegQueryDWordValue(HKCU, 'Software\Kerf', 'KeepUserData', Value) and (Value = 1);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    if not KeepUserData then
    begin
      if MsgBox(ExpandConstant('{cm:UninstallDataMsg}'),
        mbConfirmation, MB_YESNO) = IDYES then
      begin
        DelTree(ExpandConstant('{app}\data'), True, True, True);
      end;
    end;
  end;
end;
