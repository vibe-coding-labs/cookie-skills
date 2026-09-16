// read-cookies SDK for Objective-C (Foundation NSURLSession only).
// Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
//
//   ReadCookiesClient *c = [[ReadCookiesClient alloc] init];
//   NSDictionary *result = [c request:@{ @"url": @"https://api.github.com/user" } error:nil];
#import <Foundation/Foundation.h>

@interface ReadCookiesClient : NSObject
- (NSDictionary *)request:(NSDictionary *)spec error:(NSError **)error;   // POST /v1/request
- (NSDictionary *)count:(NSDictionary *)spec error:(NSError **)error;     // POST /v1/cookies/count (no cookie values)
@end
