' Sherlot - launch without a console window.
'
' Double-click this file. The server starts hidden and the app window opens
' (Edge / Chrome --app mode: no address bar, no tabs).
'
' Keep it next to server.js. This file is a launcher, not the app: it looks
' for server.js in its own folder, so copying it alone to the desktop (or to
' another machine) gets you nothing - it says so instead of failing silently.
' Want an icon on the desktop? Run make-shortcut.bat in this folder.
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

' Guard: without server.js next door there is no app to start.
'
' Why a text file and Notepad instead of MsgBox: message boxes from a script
' host can be suppressed by policy (and an error dialog that is not shown looks
' exactly like "I double-clicked and nothing happened" - verified on this
' machine: the process died with no window at all). A file opened in Notepad
' shows up no matter what the script host is allowed to draw.
If Not fso.FileExists(here & "\server.js") Then
  Dim msg, note, f
  msg = "Sherlot.vbs has to stay in the folder that contains server.js." & vbCrLf & vbCrLf _
    & "This copy is in:" & vbCrLf & here & vbCrLf & vbCrLf _
    & "For an icon on the desktop, run make-shortcut.bat in that folder." & vbCrLf _
    & "(Or: right-click Sherlot.vbs - Send to - Desktop (create shortcut).)" & vbCrLf & vbCrLf _
    & "Sherlot.vbs is a launcher, not the app: it only starts the server that sits" & vbCrLf _
    & "next to it, so a copy on its own cannot work."

  note = here & "\Sherlot-error.txt"
  On Error Resume Next
  Set f = fso.CreateTextFile(note, True)
  If Err.Number <> 0 Then
    ' Folder is read-only: put the note somewhere writable instead.
    Err.Clear
    note = sh.ExpandEnvironmentStrings("%TEMP%") & "\Sherlot-error.txt"
    Set f = fso.CreateTextFile(note, True)
  End If
  If Err.Number = 0 Then
    f.Write msg
    f.Close
  End If
  Err.Clear
  sh.Run "notepad.exe """ & note & """", 1, False
  If Err.Number <> 0 Then
    Err.Clear
    ' No Notepad either: at least point Explorer at the folder.
    sh.Run "explorer.exe /select,""" & here & """", 1, False
  End If
  On Error GoTo 0
  WScript.Quit 1
End If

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
