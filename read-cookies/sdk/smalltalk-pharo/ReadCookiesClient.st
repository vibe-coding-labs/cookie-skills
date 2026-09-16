"
read-cookies SDK for Pharo Smalltalk (Zinc HTTP Components — standard in Pharo).
Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md

Usage:
  ReadCookiesClient new request: { 'url' -> 'https://api.github.com/user' } asDictionary.
"
Object subclass: #ReadCookiesClient
    instanceVariableNames: 'baseUrl token'
    classVariableNames: ''
    package: 'ReadCookies'

ReadCookiesClient >> initialize
    super initialize.
    baseUrl := 'http://127.0.0.1:7666'.
    token := (Smalltalk os environment
        at: 'READ_COOKIES_TOKEN'
        ifAbsent: [ (Smalltalk os environment
            at: 'READ_COOKIES_TOKEN_FILE'
            ifAbsent: [ FileLocator home / '.read-cookies' / 'token' ]) asFileReference readStreamDo: [ :s | s contents ] ]) trimBoth

ReadCookiesClient >> request: specDictionary
    "Proxy an HTTP request with matching browser cookies injected server-side."
    ^ self post: '/v1/request' spec: specDictionary

ReadCookiesClient >> count: specDictionary
    "Cookie counts only (never names/values)."
    ^ self post: '/v1/cookies/count' spec: specDictionary

ReadCookiesClient >> post: path spec: specDictionary
    | client |
    client := ZnClient new.
    client
        headerAt: 'authorization' put: 'Bearer ', token;
        headerAt: 'content-type' put: 'application/json';
        url: baseUrl, path;
        contents: (STONJSON toString: specDictionary);
        contentType: ZnMimeType applicationJson;
        post.
    client response status = 200 ifFalse: [ Error signal: 'read-cookies API ', client response status printString ].
    ^ STONJSON fromString: client contents
