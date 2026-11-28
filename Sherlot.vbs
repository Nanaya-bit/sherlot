' Sherlot - launch without a console window.
'
' Double-click this file. The server starts hidden and the app window opens
' (Edge / Chrome --app mode: no address bar, no tabs).
'
' start.bat is the visible twin, for when something goes wrong: it keeps the
' log on screen. This one is for daily use, so nobody has to stare at a black
' window they don't know how to close.
'
' If Node cannot be started at all, it hands over to start.bat, which explains
' in Chinese what to install. Nothing fails silently.

Option Explicit

Dim sh, fso, here, node, cmd, extra, i

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = here

extra = ""
For i = 0 To WScript.Arguments.Count - 1
  extra = extra & " " & WScript.Arguments(i)
Next

If fso.FileExists(here & "\runtime\node.exe") Then
  node = """" & here & "\runtime\node.exe"""
Else
  node = "node"
End If

cmd = node & " server.js" & extra

On Error Resume Next
sh.Run cmd, 0, False
If Err.Number <> 0 Then
  Err.Clear
  ' No runtime, no Node on PATH: let start.bat print the readable explanation.
  sh.Run "cmd /c """ & here & "\start.bat""", 1, False
End If
On Error GoTo 0
