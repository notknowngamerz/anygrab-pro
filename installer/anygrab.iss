; AnyGrab Pro - Inno Setup installer
; Build the unpacked Electron app first: npm run dist:win
; Then compile: npm run installer   (or open this file in Inno Setup)

#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

#define MyAppName "AnyGrab Pro"
#define MyAppPublisher "AnyGrab"
#define MyAppExeName "AnyGrab Pro.exe"
#define MyAppId "{{2F5C1E9A-4B7D-4C1E-9A3F-7D6B8C2E5A11}"

; Release builds use ultra64 for the smallest download. Development/iteration
; builds can pass /DFastSetup (npm run installer:fast) to cut compile time a lot
; at the cost of a larger installer.
#ifdef FastSetup
  #define SetupCompression "lzma2/fast"
#else
  #define SetupCompression "lzma2/ultra64"
#endif

; Where the unpacked Electron app lives. scripts/build-installer.mjs passes an
; absolute path; the relative default keeps manual ISCC runs working.
#ifndef SourceAppDir
  #define SourceAppDir "..\release\pack\win-unpacked"
#endif

[Setup]
AppId={#MyAppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL=https://anygrab.app
AppSupportURL=https://anygrab.app
DefaultDirName={autopf}\AnyGrab Pro
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
LicenseFile=..\LICENSE
OutputDir=..\release
OutputBaseFilename=AnyGrab-Pro-{#MyAppVersion}-Setup
SetupIconFile=..\build\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
Compression={#SetupCompression}
LZMAUseSeparateProcess=yes
SolidCompression=yes
WizardStyle=modern
WizardImageFile=wizard-large.bmp,wizard-large-150.bmp,wizard-large-200.bmp
WizardSmallImageFile=wizard-small.bmp,wizard-small-150.bmp,wizard-small-200.bmp
WizardImageStretch=no
PrivilegesRequired=admin
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no
AllowNoIcons=yes
DisableWelcomePage=no
VersionInfoVersion={#MyAppVersion}.0
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} installer
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceAppDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; The AppUserModelID must match app.setAppUserModelId() in electron/main.cjs so
; Windows groups the window with the shortcut and shows the correct taskbar icon.
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; AppUserModelID: "com.anygrab.pro"
Name: "{group}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon; AppUserModelID: "com.anygrab.pro"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
