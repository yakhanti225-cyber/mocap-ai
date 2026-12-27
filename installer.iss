[Setup]
AppId=MocapAI
AppName=Mocap AI
AppVersion=1.1.0
DefaultDirName={localappdata}\MocapAI
DefaultGroupName=Mocap AI
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=Mocap-AI-Setup
Compression=lzma2
SolidCompression=yes
ArchitecturesAllowed=x64compatible
[Files]
Source: "stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"
[Icons]
Name: "{group}\Mocap AI"; Filename: "{app}\launch.cmd"; WorkingDir: "{app}"
Name: "{userdesktop}\Mocap AI"; Filename: "{app}\launch.cmd"; WorkingDir: "{app}"; Tasks: desktopicon
[Run]
Filename: "{app}\launch.cmd"; Description: "Launch Mocap AI"; Flags: postinstall nowait skipifsilent shellexec
