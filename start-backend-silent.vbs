Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = scriptDir & "\server"
' Launch backend silently in background (0 = hide console window)
WshShell.Run "node dist/index.js", 0, False
