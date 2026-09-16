// read-cookies SDK for Zig (std.http.Client, 0.12+).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
const std = @import("std");

pub const ReadCookiesClient = struct {
    allocator: std.mem.Allocator,
    base: []const u8,
    token: []const u8,

    pub fn init(allocator: std.mem.Allocator) !ReadCookiesClient {
        const home = std.posix.getenv("HOME") orelse "";
        const token = std.posix.getenv("READ_COOKIES_TOKEN") orelse blk: {
            const path = std.posix.getenv("READ_COOKIES_TOKEN_FILE") orelse
                try std.fmt.allocPrint(allocator, "{s}/.read-cookies/token", .{home});
            break :blk try std.fs.cwd().readFileAlloc(allocator, path, 4096);
        };
        return .{
            .allocator = allocator,
            .base = std.posix.getenv("READ_COOKIES_BASE_URL") orelse "http://127.0.0.1:7666",
            .token = std.mem.trim(u8, token, " \n\r\t"),
        };
    }

    /// Proxy an HTTP request with matching browser cookies injected server-side.
    pub fn request(self: *ReadCookiesClient, spec_json: []const u8) ![]const u8 {
        return self.post("/v1/request", spec_json);
    }

    /// Cookie counts only (never names/values).
    pub fn count(self: *ReadCookiesClient, spec_json: []const u8) ![]const u8 {
        return self.post("/v1/cookies/count", spec_json);
    }

    fn post(self: *ReadCookiesClient, path: []const u8, body: []const u8) ![]const u8 {
        const url = try std.fmt.allocPrint(self.allocator, "{s}{s}", .{ self.base, path });
        defer self.allocator.free(url);
        var client = std.http.Client{ .allocator = self.allocator };
        defer client.deinit();
        const auth = try std.fmt.allocPrint(self.allocator, "Bearer {s}", .{self.token});
        defer self.allocator.free(auth);
        var response = std.ArrayList(u8).init(self.allocator);
        defer response.deinit();
        const result = try client.fetch(.{
            .location = .{ .url = url },
            .method = .POST,
            .payload = body,
            .extra_headers = &.{
                .{ .name = "content-type", .value = "application/json" },
                .{ .name = "authorization", .value = auth },
            },
            .response_storage = .{ .dynamic = &response },
        });
        if (result.status != .ok) return error.ReadCookiesApiError;
        return self.allocator.dupe(u8, response.items);
    }
};
