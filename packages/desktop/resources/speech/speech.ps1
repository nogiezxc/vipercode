param(
  [Parameter(Mandatory = $true)][string]$CommandFile
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

# Event handlers run on the recogniser own threads. A scriptblock handed straight to
# .add_SpeechRecognized() has no runspace there and throws "There is no Runspace
# available", which killed the helper the moment someone spoke. Register-ObjectEvent
# gives each handler its own runspace, so it must be the only way events are wired.
function Write-VipercodeEvent([hashtable]$payload) {
  try {
    [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  } catch {}
}

$global:vc_listening = $false
$global:vc_inputOpen = $false
$global:vc_engine = $null
$global:vc_subs = @()

try {
  Add-Type -AssemblyName System.Speech
  $global:vc_engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]::GetCultureInfo("en-US"))
  $global:vc_engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $global:vc_engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(250)
  $global:vc_engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(600)
  $global:vc_engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(8)
} catch {
  Write-VipercodeEvent @{ type = "error"; error = $_.Exception.Message }
  exit 1
}

$global:vc_subs += Register-ObjectEvent -InputObject $global:vc_engine -EventName SpeechHypothesized -Action {
  $text = $Event.SourceEventArgs.Result.Text
  if ($text) {
    [Console]::Out.WriteLine((@{ type = "hypothesis"; text = $text } | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  }
}

$global:vc_subs += Register-ObjectEvent -InputObject $global:vc_engine -EventName SpeechRecognized -Action {
  $result = $Event.SourceEventArgs.Result
  if ($result -and $result.Text) {
    [Console]::Out.WriteLine((@{ type = "result"; text = $result.Text; confidence = $result.Confidence } | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  }
}

$global:vc_subs += Register-ObjectEvent -InputObject $global:vc_engine -EventName RecognizeCompleted -Action {
  $errorName = "$($Event.SourceEventArgs.Error)"
  if ($errorName -and $errorName -ne "NoError") {
    [Console]::Out.WriteLine((@{ type = "error"; error = $errorName } | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  }
}

Write-VipercodeEvent @{ type = "ready" }

while ($true) {
  if (Test-Path -LiteralPath $CommandFile) {
    $command = ""
    try {
      $command = (Get-Content -LiteralPath $CommandFile -Raw -ErrorAction Stop).Trim()
      Remove-Item -LiteralPath $CommandFile -Force -ErrorAction SilentlyContinue
    } catch {}

    switch ($command) {
      "start" {
        if ($global:vc_inputOpen) {
          try { $global:vc_engine.SetInputToNull() } catch {}
          $global:vc_inputOpen = $false
        }
        try {
          $global:vc_engine.SetInputToDefaultAudioDevice()
          $global:vc_inputOpen = $true
          $global:vc_listening = $true
          Write-VipercodeEvent @{ type = "state"; listening = $true }
          $global:vc_engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
        } catch {
          $global:vc_listening = $false
          Write-VipercodeEvent @{ type = "error"; error = $_.Exception.Message }
          Write-VipercodeEvent @{ type = "state"; listening = $false }
        }
      }
      "stop" {
        $global:vc_listening = $false
        try { $global:vc_engine.RecognizeAsyncCancel() } catch {}
        if ($global:vc_inputOpen) {
          try { $global:vc_engine.SetInputToNull() } catch {}
          $global:vc_inputOpen = $false
        }
        Write-VipercodeEvent @{ type = "state"; listening = $false }
      }
      "quit" {
        $global:vc_listening = $false
        try { $global:vc_engine.RecognizeAsyncCancel() } catch {}
        foreach ($sub in $global:vc_subs) { Unregister-Event -SubscriptionId $sub.Id -ErrorAction SilentlyContinue }
        try { $global:vc_engine.Dispose() } catch {}
        exit 0
      }
    }
  }
  Start-Sleep -Milliseconds 40
}
