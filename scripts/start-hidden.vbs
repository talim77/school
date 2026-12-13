' Launches VidyaOS School ERP silently in the background on http://localhost/school
Option Explicit
Dim fso, shell, appDir, dataDir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

appDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
dataDir = appDir & "\data"
If Not fso.FolderExists(dataDir) Then
  fso.CreateFolder(dataDir)
End If

shell.CurrentDirectory = appDir
cmd = "cmd /S /C """"C:\Program Files\nodejs\node.exe"" server.js >> """ & dataDir & "\server.log"" 2>&1"""
shell.Run cmd, 0, False
