# Reads the subtitle band of the game with the text reader built into Windows.
#
# Without an argument it serves the app. Standard input is pictures of 1440 by 120, one after the other, one grey
# byte a pixel and nothing else. Each answer is "<ms of the read alone> TAB <rows>", in the order of the pictures.
# A row is x, y, width, height and text, split by U+001F; rows are split by U+001E. It says "ready" first, or
# "none" when Windows has no reader.
#
# With a folder it reads every picture in it and prints file name, ms and text. That is for measuring:
#   powershell -File src\native\subtitle-ocr.ps1 <folder of pictures> > ocr.tsv
$Folder = $args[0]
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(); $t.Result }

# Subtitles are centred. Text off centre is the map clock or the HUD.
function Rows($result, $width) {
  foreach ($line in $result.Lines) {
    $l = [double]::MaxValue; $t = $l; $r = 0.0; $b = 0.0
    foreach ($word in $line.Words) {
      $box = $word.BoundingRect
      if ($box.Left -lt $l) { $l = $box.Left }; if ($box.Top -lt $t) { $t = $box.Top }
      if ($box.Right -gt $r) { $r = $box.Right }; if ($box.Bottom -gt $b) { $b = $box.Bottom }
    }
    if ([math]::Abs(($l + $r) / 2 - $width / 2) -lt $width * 0.15) { [pscustomobject]@{ Text = $line.Text; X = $l; Y = $t; W = $r - $l; H = $b - $t } }
  }
}

$out = [Console]::Out
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
if (!$engine) { if ($Folder) { throw 'Windows has no English text reader installed' }; $out.WriteLine('none'); exit }

if (!$Folder) {
  $read = $asTask.MakeGenericMethod([Windows.Media.Ocr.OcrResult])
  $gap = [string][char]31; $end = [string][char]30
  $in = [Console]::OpenStandardInput()
  $bytes = New-Object byte[] (1440 * 120)
  $buffer = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($bytes)
  $out.WriteLine('ready'); $out.Flush()
  while ($true) {
    for ($got = 0; $got -lt $bytes.Length; $got += $n) { $n = $in.Read($bytes, $got, $bytes.Length - $got); if ($n -le 0) { exit } }
    $answer = ''; $ms = 0
    try {
      $bitmap = [Windows.Graphics.Imaging.SoftwareBitmap]::CreateCopyFromBuffer($buffer, [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8, 1440, 120)
      $watch = [Diagnostics.Stopwatch]::StartNew()
      $task = $read.Invoke($null, @($engine.RecognizeAsync($bitmap))); $task.Wait()
      $ms = $watch.Elapsed.TotalMilliseconds
      $answer = (Rows $task.Result $bitmap.PixelWidth | ForEach-Object { '{0:F0}{5}{1:F0}{5}{2:F0}{5}{3:F0}{5}{4}' -f $_.X, $_.Y, $_.W, $_.H, $_.Text, $gap }) -join $end
      $bitmap.Dispose()
    } catch { }
    $out.WriteLine(("{0:F1}`t{1}" -f $ms, $answer)); $out.Flush()
  }
  exit
}

$first = $true
foreach ($f in Get-ChildItem $Folder -File | Sort-Object Name) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  if ($first) { $null = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult]); $first = $false } # the first read loads the reader
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $ms = $watch.Elapsed.TotalMilliseconds
  "{0}`t{1:F1}`t{2}" -f $f.Name, $ms, ((Rows $result $bitmap.PixelWidth | ForEach-Object { $_.Text }) -join ' | ')
  $stream.Dispose(); $bitmap.Dispose()
}
