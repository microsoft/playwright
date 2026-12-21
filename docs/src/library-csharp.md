---
id: library
title: "Getting started - Library"
---

## Introduction

Playwright can either be used with the [MSTest, NUnit, xUnit, or xUnit v3 base classes](./test-runners.md) or as a Playwright Library (this guide). If you are working on an application that utilizes Playwright capabilities or you are using Playwright with another test runner, read on.

## Usage

Create a console project and add the Playwright dependency.

```bash
# Create project
dotnet new console -n PlaywrightDemo
cd PlaywrightDemo

# Add project dependency
dotnet add package Microsoft.Playwright
# Build the project
dotnet build
# Install required browsers - replace netX with actual output folder name, e.g. net8.0.
pwsh bin/Debug/netX/playwright.ps1 install

# If the pwsh command does not work (throws TypeNotFound), make sure to use an up-to-date version of PowerShell.
dotnet tool update --global PowerShell
```

Create a `Program.cs` that will navigate to `https://playwright.dev/dotnet` and take a screenshot in Chromium.

```csharp
using Microsoft.Playwright;

using var playwright = await Playwright.CreateAsync();
await using var browser = await playwright.Chromium.LaunchAsync();
var page = await browser.NewPageAsync();
await page.GotoAsync("https://playwright.dev/dotnet");
await page.ScreenshotAsync(new()
{
    Path = "screenshot.png"
});
```

Now run it.

```bash
dotnet run
```

By default, Playwright runs the browsers in headless mode. To see the browser UI, set [`option: BrowserType.launch.headless`] option to `false`. You can also use [`option: BrowserType.launch.slowMo`] to slow down execution. Learn more in the debugging tools [section](./debug.md).

```csharp
await using var browser = await playwright.Firefox.LaunchAsync(new()
{
    Headless = false,
    SlowMo = 50,
});
```

## Using Assertions

You can do the following to leverage Playwright's web-first assertions when you are using your own test framework. These will automatically retry until the condition is met, e.g. an element has a certain text or the timeout is reached:

```csharp
using Microsoft.Playwright;
using static Microsoft.Playwright.Assertions;

// Change the default 5 seconds timeout if you'd like.
SetDefaultExpectTimeout(10_000);

using var playwright = await Playwright.CreateAsync();
await using var browser = await playwright.Chromium.LaunchAsync();
var page = await browser.NewPageAsync();
await page.GotoAsync("https://playwright.dev/dotnet");
await Expect(page.GetByRole(AriaRole.Link, new() { Name = "Get started" })).ToBeVisibleAsync();
```

## Bundle drivers for different platforms

Playwright by default does bundle only the driver for the .NET publish target runtime. If you want to bundle for additional platforms, you can
override this behavior by using either `all`, `none` or `linux`, `win`, `osx` in your project file.

```xml
<PropertyGroup>
  <PlaywrightPlatform>all</PlaywrightPlatform>
</PropertyGroup>
```

or:

```xml
<PropertyGroup>
  <PlaywrightPlatform>osx;linux</PlaywrightPlatform>
</PropertyGroup>
```

## Download fewer driver packages

Each driver package ships a per-platform driver required for Playwright to operate:

- `Microsoft.Playwright.Driver.win-x64`
- `Microsoft.Playwright.Driver.linux-x64`
- `Microsoft.Playwright.Driver.linux-arm64`
- `Microsoft.Playwright.Driver.osx-x64`
- `Microsoft.Playwright.Driver.osx-arm64`

`Microsoft.Playwright` depends on all of them, so NuGet downloads the drivers for all platforms by default. To download fewer packages, list the ones that you do not need as [`PrunePackageReference`](https://learn.microsoft.com/nuget/consume-packages/package-references-in-project-files#prunepackagereference) items. This requires .NET SDK 9.0.200 or newer. Older versions of the SDK ignore these items and download all packages.

Put the items in a [`Directory.Build.props`](https://learn.microsoft.com/visualstudio/msbuild/customize-by-directory) file next to your solution. They must apply to every project that uses Playwright, including the projects that use it through a project reference.

### Only the current platform

```xml title="Directory.Build.props"
<Project>
  <PropertyGroup>
    <RestoreEnablePackagePruning>true</RestoreEnablePackagePruning>
  </PropertyGroup>
  <ItemGroup>
    <!-- Skip all driver packages... -->
    <PrunePackageReference Include="Microsoft.Playwright.Driver.win-x64;Microsoft.Playwright.Driver.linux-x64;Microsoft.Playwright.Driver.linux-arm64;Microsoft.Playwright.Driver.osx-x64;Microsoft.Playwright.Driver.osx-arm64" Version="99999.0.0" />
    <!-- ...except the one for the current platform. -->
    <PrunePackageReference Remove="Microsoft.Playwright.Driver.$(NETCoreSdkPortableRuntimeIdentifier)" />
  </ItemGroup>
</Project>
```

If you also build for another platform, for example for a Linux container on Windows, keep the package of that platform too:

```xml
<PrunePackageReference Remove="Microsoft.Playwright.Driver.linux-x64" />
```

The `PlaywrightPlatform` property from the previous section copies only the drivers from the packages that are installed.

:::note
If you use a NuGet lock file, skip the same packages on every machine. Otherwise, restoring in locked mode can fail.
:::

### Windows on Arm

There is no separate package for `win-arm64`: Playwright uses the `win-x64` package there. The recipe above skips that package on Windows on Arm, so keep it explicitly. Add this line after the other `PrunePackageReference` items:

```xml
<PrunePackageReference Remove="Microsoft.Playwright.Driver.win-x64" Condition="'$(NETCoreSdkPortableRuntimeIdentifier)' == 'win-arm64'" />
```

### Your own Node.js

With a Node.js that is already installed, Playwright does not need the driver packages, so skip each of them:

```xml title="Directory.Build.props"
<Project>
  <PropertyGroup>
    <RestoreEnablePackagePruning>true</RestoreEnablePackagePruning>
  </PropertyGroup>
  <ItemGroup>
    <PrunePackageReference Include="Microsoft.Playwright.Driver.win-x64;Microsoft.Playwright.Driver.linux-x64;Microsoft.Playwright.Driver.linux-arm64;Microsoft.Playwright.Driver.osx-x64;Microsoft.Playwright.Driver.osx-arm64" Version="99999.0.0" />
  </ItemGroup>
</Project>
```

Then set the `PLAYWRIGHT_NODEJS_PATH` environment variable to the full path of the Node.js executable, both when you install browsers and when you run your code. [Learn more](./browsers.md#using-a-pre-installed-nodejs) about using a pre-installed Node.js.
