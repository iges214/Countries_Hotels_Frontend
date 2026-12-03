using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection.Extensions;
using NoName_Hotel.Application.Contracts;
using NoName_Hotel.Tests;
using NoName_Hotel.Infrastructure.Data;
using NoName_Hotel.Domain.Entities.Models;
using NoName_Hotel.Application.Contracts.AuthContracts;
using NoName_Hotel.Application.Services.AuthServices;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
// Test-only HTTP bridge to the SUPPLIED backend controllers/services with isolated SQLite.
// It never reads or writes the configured SQL Server database. No production host changes.
// TestServer has no listening address for the optional monitoring poller.
using var original = new TestApplication(healthChecksUiEnabled: false);
var apiRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../../NoName_Hotel.sol/NoName_Hotel.api"));
var mail = new CapturedMail();
using var factory = original.WithWebHostBuilder(host => host.UseContentRoot(apiRoot)
    .UseSetting("PasswordReset:FrontendUrl", "http://127.0.0.1:5173")
    .ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["EmailVerification:FrontendUrl"] = "http://127.0.0.1:5173",
        ["GoogleAuthentication:Enabled"] = (Environment.GetEnvironmentVariable("IGES_GOOGLE_AUTH_TESTS") == "1").ToString(),
        ["GoogleAuthentication:ClientId"] = "iges-harness.apps.googleusercontent.com",
        ["GoogleAuthentication:AllowedOrigins:0"] = "http://127.0.0.1:5173"
    }))
    .ConfigureServices(services =>
    {
        services.RemoveAll<IHotelMailSender>();
        services.AddSingleton<IHotelMailSender>(mail);
        services.RemoveAll<IDataProtectionProvider>(); services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
        if (Environment.GetEnvironmentVariable("IGES_GOOGLE_AUTH_TESTS") == "1")
        {
            services.RemoveAll<IGoogleCredentialValidator>(); services.AddSingleton<IGoogleCredentialValidator, HarnessGoogle>();
        }
    }));
using (var scope = factory.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<NoName_hotel_DbContext>();
    await db.Database.EnsureCreatedAsync();
    db.Users.AddRange(new ApplicationUser { Id = "guest", UserName = "guest@example.test" }, new ApplicationUser { Id = "other", UserName = "other@example.test" });
    db.Countries.Add(new Country { CountryId = 1, Name = "Nigeria", ShortName = "NG" });
    var hotel = new Hotel { Id = 1, CountryId = 1, Rating = 4.5, PerNightRate = 100, TotalRooms = 6 };
    db.Hotels.Add(hotel);
    db.Rooms.AddRange(TestApplication.SeedRoom(1, 1, 100), TestApplication.SeedRoom(2, 1, 101));
    hotel.Name = "IGES · Isolated test branch";
    hotel.City = "Warri"; hotel.State = "Delta State"; hotel.Address = "Isolated automated test fixture";
    hotel.TotalRooms = 6;
    var twin = TestApplication.SeedRoom(3, 1, 160);
    var vip = TestApplication.SeedRoom(4, 1, 210);
    var suite = TestApplication.SeedRoom(5, 1, 350); suite.IsHoneymoonSuite = true;
    var platinum = TestApplication.SeedRoom(6, 1, 480);
    db.Rooms.AddRange(twin, vip, suite, platinum);
    await db.SaveChangesAsync();
    if (Environment.GetEnvironmentVariable("IGES_EMAIL_VERIFICATION_TESTS") == "1")
        await scope.ServiceProvider.GetRequiredService<IEmailVerificationStore>().ActivateAsync();
}
using var client = factory.CreateClient(new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactoryClientOptions
{
    BaseAddress = new Uri("https://localhost"),
    HandleCookies = false
});
var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:5199");
var app = builder.Build();
// TestApplication owns a single in-memory SQLite connection. Keep forwarded HTTP
// requests sequential; production SQL Server uses its normal connection pool.
using var requestGate = new SemaphoreSlim(1, 1);
app.MapGet("/harness/ready", () => "Isolated supplied-backend test host");
app.Run(async context =>
{
    if (context.Request.Path == "/harness/ready") { await context.Response.WriteAsync("Isolated supplied-backend test host"); return; }
    // Only this isolated loopback test bridge drains jobs and exposes the fake inbox.
    // There are no test-mail endpoints or fake Google validators in the real API.
    if (context.Request.Path == "/harness/recovery-code")
    {
        await requestGate.WaitAsync(context.RequestAborted);
        try
        {
            using var scope = factory.Services.CreateScope();
            var recovery = scope.ServiceProvider.GetRequiredService<PasswordRecoveryService>();
            while (await recovery.ProcessNextAsync(context.RequestAborted)) { }
            if (mail.Codes.TryGetValue(context.Request.Query["email"].ToString(), out var code))
                await context.Response.WriteAsJsonAsync(new { code });
            else context.Response.StatusCode = 404;
        }
        finally { requestGate.Release(); }
        return;
    }
    if (context.Request.Path == "/harness/verification-link")
    {
        if (mail.VerificationLinks.TryGetValue(context.Request.Query["email"].ToString(), out var link))
            await context.Response.WriteAsJsonAsync(new { link });
        else context.Response.StatusCode = 404;
        return;
    }
    await requestGate.WaitAsync(context.RequestAborted);
    try
    {
    using var message = new HttpRequestMessage(new HttpMethod(context.Request.Method), context.Request.Path + context.Request.QueryString);
    if (context.Request.ContentLength > 0)
    {
        message.Content = new StreamContent(context.Request.Body);
        if (context.Request.ContentType is not null) message.Content.Headers.TryAddWithoutValidation("Content-Type", context.Request.ContentType);
    }
    if (context.Request.Headers.TryGetValue("Authorization", out var auth)) message.Headers.TryAddWithoutValidation("Authorization", auth.ToString());
    foreach (var header in new[] { "Cookie", "X-IGES-Session", "Sec-Fetch-Site", "Origin", "X-IGES-Google", "Accept" })
        if (context.Request.Headers.TryGetValue(header, out var value))
            message.Headers.TryAddWithoutValidation(header, value.ToArray());
    using var response = await client.SendAsync(message);
    context.Response.StatusCode = (int)response.StatusCode;
    context.Response.ContentType = response.Content.Headers.ContentType?.ToString() ?? "application/json";
    if (response.Headers.TryGetValues("Retry-After", out var retry)) context.Response.Headers["Retry-After"] = retry.First();
    if (response.Headers.TryGetValues("Set-Cookie", out var cookies))
        context.Response.Headers.Append("Set-Cookie", cookies.ToArray());
    await response.Content.CopyToAsync(context.Response.Body);
    }
    finally { requestGate.Release(); }
});
await app.RunAsync();

sealed class CapturedMail : IHotelMailSender
{
    public bool IsConfigured => true;
    public System.Collections.Concurrent.ConcurrentDictionary<string, string> Codes { get; } = new(StringComparer.OrdinalIgnoreCase);
    public System.Collections.Concurrent.ConcurrentDictionary<string, string> VerificationLinks { get; } = new(StringComparer.OrdinalIgnoreCase);
    public Task SendAsync(string recipient, string subject, string body, CancellationToken cancellationToken)
    {
        if (subject.StartsWith("Your password recovery code", StringComparison.Ordinal))
        {
            Codes[recipient] = System.Text.RegularExpressions.Regex.Match(body, @"\b[0-9]{6}\b").Value;
            return Task.CompletedTask;
        }
        var link = body.Split('\n').Single(line => line.StartsWith("http://127.0.0.1:5173/", StringComparison.Ordinal));
        if (new Uri(link).AbsolutePath == "/verify-email") VerificationLinks[recipient] = link;
        return Task.CompletedTask;
    }
    public Task SendReplyAsync(string recipient, string subject, string body, string? replyTo, CancellationToken cancellationToken) =>
        Task.CompletedTask;
}

sealed class HarnessGoogle : IGoogleCredentialValidator
{
    public Task<GoogleIdentity?> ValidateAsync(string credential, CancellationToken cancellationToken) =>
        Task.FromResult<GoogleIdentity?>(credential.StartsWith("harness:", StringComparison.Ordinal)
            ? new("harness-google-subject", "google-browser@gmail.com", true, null, "Google", "Browser", credential[8..]) : null);
}
