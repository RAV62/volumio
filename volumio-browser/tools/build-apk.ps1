param(
    [string]$JdkHome = $env:JAVA_HOME,
    [string]$AndroidSdk = $(if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } elseif ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }),
    [string]$Platform = 'android-34',
    [string]$BuildTools = '34.0.0',
    [string]$Output = ''
)

$ErrorActionPreference = 'Continue'
$project = Split-Path -Parent $PSScriptRoot
# Windows aapt2 fails to open absolute paths containing non-ASCII characters.
# Run the tools from the project directory and pass relative paths to aapt2.
Set-Location -LiteralPath $project
$manifestSource = Join-Path $project 'app\src\main\AndroidManifest.xml'
$resDir = Join-Path $project 'app\src\main\res'
$javaDir = Join-Path $project 'app\src\main\java'
$assetsDir = Join-Path $project 'app\src\main\assets'
$gradleFile = Join-Path $project 'app\build.gradle'
$buildDir = Join-Path $project 'build\manual'
$genDir = Join-Path $buildDir 'gen'
$classesDir = Join-Path $buildDir 'classes'
$dexDir = Join-Path $buildDir 'dex'
$androidJar = Join-Path $AndroidSdk "platforms\$Platform\android.jar"
$buildToolsDir = Join-Path $AndroidSdk "build-tools\$BuildTools"

$gradleText = Get-Content -LiteralPath $gradleFile -Raw -Encoding UTF8
$versionCodeMatch = [regex]::Match($gradleText, 'versionCode\s+(\d+)')
$versionNameMatch = [regex]::Match($gradleText, 'versionName\s+"([^"]+)"')
if (-not $versionCodeMatch.Success -or -not $versionNameMatch.Success) {
    throw "Cannot read versionCode/versionName from $gradleFile"
}
$versionCode = $versionCodeMatch.Groups[1].Value
$versionName = $versionNameMatch.Groups[1].Value
if ([string]::IsNullOrWhiteSpace($Output)) {
    $Output = "dist\VolumioBrowser-$versionName.apk"
}

if (-not (Test-Path -LiteralPath $androidJar)) {
    $availablePlatform = Get-ChildItem (Join-Path $AndroidSdk 'platforms') -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'android.jar') } |
        Sort-Object Name |
        Select-Object -Last 1
    if ($availablePlatform) {
        $Platform = $availablePlatform.Name
        $androidJar = Join-Path $AndroidSdk "platforms\$Platform\android.jar"
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $buildToolsDir 'aapt2.exe'))) {
    $availableBuildTools = Get-ChildItem (Join-Path $AndroidSdk 'build-tools') -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'aapt2.exe') } |
        Sort-Object Name |
        Select-Object -Last 1
    if ($availableBuildTools) {
        $BuildTools = $availableBuildTools.Name
        $buildToolsDir = Join-Path $AndroidSdk "build-tools\$BuildTools"
    }
}

if ([string]::IsNullOrWhiteSpace($JdkHome)) {
    $jdkCandidates = @()
    $jdkCandidates += 'C:\Program Files\Android\Android Studio\jbr'
    $jdkCandidates += Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'jdk-17*' } |
        ForEach-Object { $_.FullName }
    $jdkCandidates += Get-ChildItem 'C:\Program Files\Microsoft' -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'jdk-17*' } |
        ForEach-Object { $_.FullName }
    $JdkHome = $jdkCandidates | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'bin\javac.exe') } | Select-Object -First 1
}

function Require-File([string]$Path, [string]$Hint) {
    if (-not (Test-Path -LiteralPath $Path)) {
        throw "Missing $Path. $Hint"
    }
}

if ([string]::IsNullOrWhiteSpace($JdkHome)) {
    throw 'Install JDK 17 and pass -JdkHome C:\path\to\jdk-17 or set JAVA_HOME.'
}

Require-File (Join-Path $JdkHome 'bin\javac.exe') 'JDK 17 is required, a JRE is not enough.'
Require-File $androidJar "Install Android SDK Platform $Platform."
Require-File (Join-Path $buildToolsDir 'aapt2.exe') "Install Android SDK Build-Tools $BuildTools."
Require-File (Join-Path $buildToolsDir 'd8.bat') "Install Android SDK Build-Tools $BuildTools."
Require-File (Join-Path $buildToolsDir 'zipalign.exe') "Install Android SDK Build-Tools $BuildTools."
Require-File (Join-Path $buildToolsDir 'apksigner.bat') "Install Android SDK Build-Tools $BuildTools."

$env:JAVA_HOME = $JdkHome
$env:ANDROID_HOME = $AndroidSdk
$env:ANDROID_SDK_ROOT = $AndroidSdk
$env:PATH = (Join-Path $JdkHome 'bin') + ';' + $env:PATH

$javac = Join-Path $JdkHome 'bin\javac.exe'
$jar = Join-Path $JdkHome 'bin\jar.exe'
$keytool = Join-Path $JdkHome 'bin\keytool.exe'
$aapt2 = Join-Path $buildToolsDir 'aapt2.exe'
$d8 = Join-Path $buildToolsDir 'd8.bat'
$zipalign = Join-Path $buildToolsDir 'zipalign.exe'
$apksigner = Join-Path $buildToolsDir 'apksigner.bat'

if (Test-Path -LiteralPath $buildDir) {
    Remove-Item -LiteralPath $buildDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $genDir, $classesDir, $dexDir | Out-Null

# Gradle takes package/minSdk/targetSdk from build.gradle, while aapt2 needs
# them in the manifest. Build a temporary manifest for the manual pipeline.
$manifestText = Get-Content -LiteralPath $manifestSource -Raw -Encoding UTF8
$manifestText = $manifestText.Replace(
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
    "<manifest xmlns:android=`"http://schemas.android.com/apk/res/android`" package=`"ru.rav62.volumiobrowser`" android:versionCode=`"$versionCode`" android:versionName=`"$versionName`">"
)
$manifestText = $manifestText.Replace(
    "android:versionName=`"$versionName`">",
    "android:versionName=`"$versionName`">`r`n`r`n    <uses-sdk android:minSdkVersion=`"23`" android:targetSdkVersion=`"34`" />"
)
$manifest = Join-Path $buildDir 'AndroidManifest.xml'
Set-Content -LiteralPath $manifest -Value $manifestText -Encoding UTF8

Write-Host '1/6 Compile resources (aapt2 compile)'
$compiledRes = Join-Path $buildDir 'compiled-res.zip'
& $aapt2 compile --dir 'app\src\main\res' -o 'build\manual\compiled-res.zip'
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed with code $LASTEXITCODE" }

Write-Host '2/6 Link resources and R.java (aapt2 link)'
$baseApk = Join-Path $buildDir 'base.apk'
$assetArgs = @()
if (Test-Path -LiteralPath $assetsDir) { $assetArgs = @('-A', 'app\src\main\assets') }
& $aapt2 link -o 'build\manual\base.apk' -I $androidJar --manifest 'build\manual\AndroidManifest.xml' --java 'build\manual\gen' --auto-add-overlay @assetArgs 'build\manual\compiled-res.zip'
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed with code $LASTEXITCODE" }

Write-Host '3/6 Compile Java'
$sources = @()
$sources += Get-ChildItem -LiteralPath $javaDir -Recurse -Filter '*.java' | ForEach-Object { $_.FullName }
$sources += Get-ChildItem -LiteralPath $genDir -Recurse -Filter '*.java' | ForEach-Object { $_.FullName }
& $javac -encoding UTF-8 --release 17 -classpath $androidJar -d $classesDir $sources
if ($LASTEXITCODE -ne 0) { throw "javac failed with code $LASTEXITCODE" }

Write-Host '4/6 Build DEX (d8)'
$classesJar = Join-Path $buildDir 'classes.jar'
& $jar --create --file $classesJar -C $classesDir .
if ($LASTEXITCODE -ne 0) { throw "jar failed with code $LASTEXITCODE" }
& $d8 --lib $androidJar --min-api 23 --output $dexDir $classesJar
if ($LASTEXITCODE -ne 0) { throw "d8 failed with code $LASTEXITCODE" }

Write-Host '5/6 Package APK'
$withDexApk = Join-Path $buildDir 'with-dex.apk'
Copy-Item -LiteralPath $baseApk -Destination $withDexApk
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($withDexApk, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    $dexEntry = $zip.GetEntry('classes.dex')
    if ($dexEntry) { $dexEntry.Delete() }
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip,
        (Join-Path $dexDir 'classes.dex'),
        'classes.dex',
        [System.IO.Compression.CompressionLevel]::Optimal
    )
}
finally {
    $zip.Dispose()
}

$alignedApk = Join-Path $buildDir 'aligned.apk'
& $zipalign -f -p 4 $withDexApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed with code $LASTEXITCODE" }

$outputPath = if ([System.IO.Path]::IsPathRooted($Output)) { $Output } else { Join-Path $project $Output }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $outputPath) | Out-Null

$debugKeystore = Join-Path $project 'debug.keystore'
if (-not (Test-Path -LiteralPath $debugKeystore)) {
    & $keytool -genkeypair -keystore $debugKeystore -storepass android -alias androiddebugkey -keypass android -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000 *> $null
    if ($LASTEXITCODE -ne 0) { throw "keytool failed with code $LASTEXITCODE" }
}

Write-Host '6/6 Sign with debug key'
& $apksigner sign --ks $debugKeystore --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out $outputPath $alignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner failed with code $LASTEXITCODE" }
& $apksigner verify --verbose $outputPath | Select-Object -First 12
& $aapt2 dump badging $outputPath | Select-Object -First 4
Write-Host "Done: $outputPath"
