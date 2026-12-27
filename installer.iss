[Setup]
AppId=MocapAI
AppName=Mocap AI
AppVersion=1.1.1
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
Name: "lanfirewall"; Description: "Allow phone connection on private Wi-Fi (administrator approval required)"; Flags: unchecked
[Icons]
Name: "{group}\Mocap AI"; Filename: "{app}\launch.cmd"; WorkingDir: "{app}"
Name: "{userdesktop}\Mocap AI"; Filename: "{app}\launch.cmd"; WorkingDir: "{app}"; Tasks: desktopicon
[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -Command ""Start-Process netsh.exe -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name=MocapAI-Phone dir=in action=allow protocol=TCP localport=7466 profile=private remoteip=localsubnet'"""; Tasks: lanfirewall; Flags: runhidden waituntilterminated

Filename: "{app}\launch.cmd"; Description: "Launch Mocap AI"; Flags: postinstall nowait skipifsilent shellexec
