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
# Install required browsers and the Node.js driver - replace netX with actual output folder name, e.g. net8.0.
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

## Driver and Node.js

Playwright talks to a driver that runs on Node.js. The build copies the driver to the `.playwright` folder of the output directory. The driver is the same for every platform.

The `Microsoft.Playwright` package does not include Node.js. The [`install` command](./browsers.md#install-driver-and-browsers) downloads the Node.js binary for the platform that it runs on, together with the browsers. When you publish your application and run it on another machine, run the command on that machine too.

```bash
pwsh playwright.ps1 install
```

To download only Node.js, for example when your application uses a browser that is already on the machine, pass `driver`:

```bash
pwsh playwright.ps1 install driver
```

To run the driver with a Node.js that is already on the machine, set the [`PLAYWRIGHT_NODEJS_PATH`](./browsers.md#using-a-pre-installed-nodejs) environment variable.

Earlier versions of the package included Node.js for every platform, and the `PlaywrightPlatform` property selected the platforms to copy to the output directory. The property now has only one use: `none` keeps the driver out of the output directory.

```xml
<PropertyGroup>
  <PlaywrightPlatform>none</PlaywrightPlatform>
</PropertyGroup>
```
