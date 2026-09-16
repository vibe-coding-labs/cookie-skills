#import "ReadCookiesClient.h"

@implementation ReadCookiesClient
- (NSString *)token {
    NSString *env = [[NSProcessInfo processInfo] environment][@"READ_COOKIES_TOKEN"];
    if (env) return env;
    NSString *path = [[NSProcessInfo processInfo] environment][@"READ_COOKIES_TOKEN_FILE"]
        ?: [NSHomeDirectory() stringByAppendingPathComponent:@".read-cookies/token"];
    NSString *t = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    return [t stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
}

- (NSDictionary *)post:(NSString *)path spec:(NSDictionary *)spec error:(NSError **)error {
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:7666%@", path]]];
    req.HTTPMethod = @"POST";
    [req setValue:@"application/json" forHTTPHeaderField:@"content-type"];
    [req setValue:[NSString stringWithFormat:@"Bearer %@", [self token]] forHTTPHeaderField:@"authorization"];
    req.HTTPBody = [NSJSONSerialization dataWithJSONObject:spec options:0 error:nil];
    NSHTTPURLResponse *res = nil;
    NSData *data = [NSURLConnection sendSynchronousRequest:req returningResponse:&res error:error];
    if (*error) return nil;
    if (res.statusCode != 200) {
        *error = [NSError errorWithDomain:@"read-cookies" code:res.statusCode
                                 userInfo:@{NSLocalizedDescriptionKey: [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]}];
        return nil;
    }
    return [NSJSONSerialization JSONObjectWithData:data options:0 error:error];
}

- (NSDictionary *)request:(NSDictionary *)spec error:(NSError **)error { return [self post:@"/v1/request" spec:spec error:error]; }
- (NSDictionary *)count:(NSDictionary *)spec error:(NSError **)error { return [self post:@"/v1/cookies/count" spec:(spec ?: @{}) error:error]; }
@end
