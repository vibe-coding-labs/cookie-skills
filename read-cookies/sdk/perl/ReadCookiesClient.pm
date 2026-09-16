#!/usr/bin/env perl
# read-cookies SDK for Perl (core HTTP::Tiny since 5.14 + JSON::PP).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   my $c = ReadCookiesClient->new;
#   my $result = $c->request({ url => "https://api.github.com/user" });
package ReadCookiesClient;
use strict;
use warnings;
use HTTP::Tiny;
use JSON::PP;

sub new {
    my ($class, %args) = @_;
    my $token = $args{token} // $ENV{READ_COOKIES_TOKEN};
    if (!defined $token) {
        my $file = $ENV{READ_COOKIES_TOKEN_FILE} // "$ENV{HOME}/.read-cookies/token";
        open my $fh, '<', $file or die "token file $file: $!";
        $token = do { local $/; <$fh> };
        $token =~ s/^\s+|\s+$//g;
    }
    return bless {
        base  => $args{base_url} // $ENV{READ_COOKIES_BASE_URL} // 'http://127.0.0.1:7666',
        token => $token,
        http  => HTTP::Tiny->new(timeout => 120),
        json  => JSON::PP->new,
    }, $class;
}

# Proxy an HTTP request with matching browser cookies injected server-side.
sub request { my ($self, $spec) = @_; return $self->_post('/v1/request', $spec); }

# Cookie counts only (never names/values).
sub count { my ($self, $spec) = @_; return $self->_post('/v1/cookies/count', $spec // {}); }

sub _post {
    my ($self, $path, $payload) = @_;
    my $res = $self->{http}->post("$self->{base}$path", {
        headers => { 'content-type' => 'application/json', authorization => "Bearer $self->{token}" },
        content => $self->{json}->encode($payload),
    });
    die "read-cookies API $res->{status}: $res->{content}" unless $res->{success};
    return $self->{json}->decode($res->{content});
}

1;
