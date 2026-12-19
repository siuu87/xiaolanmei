param(
  [Parameter(Mandatory = $true)][string]$TextFile,
  [Parameter(Mandatory = $true)][string]$Voice,
  [Parameter(Mandatory = $true)][string]$OutWav
)

# 夜间电台 TTS（2026-12-17 M2）：Windows OneCore 离线语音合成。
# 用法：powershell.exe -NoProfile -ExecutionPolicy Bypass -File tts-winrt.ps1 <textFile> <Voice> <outWav>
# 只依赖系统自带 WinRT SpeechSynthesizer（中文 Windows 自带 Kangkang / Huihui / Yaoyao 等语音），不联网。
# 注意：需要 Windows PowerShell 5.1（powershell.exe）；pwsh 7 没有 System.Runtime.WindowsRuntime 互操作程序集。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]

function Await($WinRtTask, $ResultType) {
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  $netTask = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

$text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
if (-not $text -or -not $text.Trim()) { throw 'empty text' }

$allVoices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
# 先精确找请求的音色（比如 Kangkang 匹配 "Microsoft Kangkang"）；找不到就退回任意中文音色，别让用户听不到声音。
$voiceInfo = $allVoices | Where-Object { $_.DisplayName -match [regex]::Escape($Voice) } | Select-Object -First 1
if (-not $voiceInfo) {
  $voiceInfo = $allVoices | Where-Object { $_.Language -match 'zh' -or $_.DisplayName -match 'Chinese|中文' } | Select-Object -First 1
}
if (-not $voiceInfo) { throw ('no usable voice (requested: ' + $Voice + ')') }

$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$synth.Voice = $voiceInfo
$stream = Await ($synth.SynthesizeTextToStreamAsync($text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
$fs = [System.IO.File]::Create($OutWav)
try {
  $netStream.CopyTo($fs)
} finally {
  $fs.Dispose()
  $netStream.Dispose()
  $stream.Dispose()
}
if ((Get-Item $OutWav).Length -le 44) { throw 'synthesized audio is empty' }
