#ifndef StageDir
  #error StageDir is required
#endif
#ifndef OutputDir
  #error OutputDir is required
#endif

[Setup]
AppId={{9A871C53-65B6-498A-ACEE-E42A6AB0711F}
AppName=Companion Host
AppVersion=0.1.0-preview
AppPublisher=Companion Host project
AppPublisherURL=https://github.com/divyamanand/Eli6Overlay
DefaultDirName={localappdata}\Programs\Companion Host
DefaultGroupName=Companion Host
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=CompanionHost-0.1.0-preview-win-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
UninstallDisplayIcon={app}\CompanionHost.exe
CloseApplications=yes
RestartApplications=no

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Companion Host"; Filename: "{app}\CompanionHost.exe"; WorkingDir: "{app}"
Name: "{autoprograms}\Companion Host Setup Guide"; Filename: "{app}\SETUP.md"
