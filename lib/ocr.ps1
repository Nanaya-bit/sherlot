# 用 Windows 自带的识别引擎（Windows.Media.Ocr）把一张图里的文字读出来。
#
# 两个坑：
#   ① 参数：这台机器上 PowerShell 5.1 走 -File 时命名参数绑不上（试过 -Path/-Dest，
#      脚本里读到的是空串），所以改成读环境变量 SHERLOT_OCR_IN / SHERLOT_OCR_OUT。
#   ② 编码：控制台默认 GBK，Node 按 UTF-8 读回来全是乱码。结果统一写到 OUT 指的
#      临时文件（UTF-8，无 BOM），由 Node 去读那个文件。
$ErrorActionPreference = 'Stop'

$src = $env:SHERLOT_OCR_IN
$dst = $env:SHERLOT_OCR_OUT

function Write-Result($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [System.IO.File]::WriteAllText($dst, $json, (New-Object System.Text.UTF8Encoding($false)))
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
  }
  [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
  [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null

  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($src)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  # 优先中文引擎；没有中文包就退到系统语言
  $engine = $null
  $langs = @()
  foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) { $langs += $l.LanguageTag }
  foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($l.LanguageTag -like 'zh*') { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l); break }
  }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) {
    Write-Result @{ ok = $false; reason = 'NO_ENGINE'; langs = $langs }
    exit 0
  }

  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @()
  foreach ($ln in $result.Lines) { $lines += $ln.Text }

  Write-Result @{
    ok    = $true
    lang  = $engine.RecognizerLanguage.LanguageTag
    langs = $langs
    lines = $lines
  }
} catch {
  Write-Result @{ ok = $false; reason = $_.Exception.Message }
}
