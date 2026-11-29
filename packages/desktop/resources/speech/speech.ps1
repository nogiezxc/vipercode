param(
  [Parameter(Mandatory = $true)][string]$CommandFile
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

function Send-Event($payload) {
  try {
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  } catch {}
}

$global:listening = $false
$global:inputOpen = $false

try {
  Add-Type -AssemblyName System.Speech
  $global:engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]::GetCultureInfo("en-US"))
  $global:engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $global:engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(200)
  $global:engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(500)
  $global:engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(6)
} catch {
  Send-Event @{ type = "error"; error = $_.Exception.Message }
  exit 1
}

Register-ObjectEvent -InputObject $global:engine -EventName SpeechHypothesized -Action {
  $text = $Event.SourceEventArgs.Result.Text
  if ($text) { Send-Event @{ type = "hypothesis"; text = $text } }
} | Out-Null

Register-ObjectEvent -InputObject $global:engine -EventName SpeechRecognized -Action {
  $result = $Event.SourceEventArgs.Result
  if ($result -and $result.Text) {
    Send-Event @{ type = "result"; text = $result.Text; confidence = $result.Confidence }
  }
} | Out-Null

Register-ObjectEvent -InputObject $global:engine -EventName RecognizeCompleted -Action {
  $error = $Event.SourceEventArgs.Error
  if ($error) {
    Send-Event @{ type = "error"; error = $error.ToString() }
  }
  if (-not $global:listening) {
    try { $global:engine.SetInputToNull() } catch {}
    $global:inputOpen = $false
    Send-Event @{ type = "state"; listening = $false }
  }
} | Out-Null

Send-Event @{ type = "ready" }

while ($true) {
  if (Test-Path -LiteralPath $CommandFile) {
    $command = ""
    try {
      $command = (Get-Content -LiteralPath $CommandFile -Raw -ErrorAction Stop).Trim()
      Remove-Item -LiteralPath $CommandFile -Force -ErrorAction SilentlyContinue
    } catch {}

    switch ($command) {
      "start" {
        if (-not $global:inputOpen) {
          try {
            $global:engine.SetInputToDefaultAudioDevice()
            $global:inputOpen = $true
          } catch {
            Send-Event @{ type = "error"; error = $_.Exception.Message }
            break
          }
        }
        $global:listening = $true
        Send-Event @{ type = "state"; listening = $true }
        try {
          $global:engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
        } catch {
          Send-Event @{ type = "error"; error = $_.Exception.Message }
        }
      }
      "stop" {
        $global:listening = $false
        try { $global:engine.RecognizeAsyncStop() } catch {}
        Send-Event @{ type = "state"; listening = $false }
      }
      "quit" {
        try { $global:engine.RecognizeAsyncCancel() } catch {}
        try { $global:engine.Dispose() } catch {}
        exit 0
      }
    }
  }
  Start-Sleep -Milliseconds 40
}