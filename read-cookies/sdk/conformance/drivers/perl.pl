#!/usr/bin/perl
# Conformance driver: perl SDK. Env: BASE, TOKEN, UPSTREAM, CASES_FILE.
use strict;
use warnings;
use FindBin;
use lib "$FindBin::RealBin/../../perl";
use JSON::PP;
use LWP::UserAgent;
use ReadCookiesClient;

my $json   = JSON::PP->new;
my $base   = $ENV{BASE};
my $up     = $ENV{UPSTREAM};
my $secret = "CONFORMANCE_SECRET_do_not_leak";
open my $cases_fh, "<", $ENV{CASES_FILE} or die "CASES_FILE: $!";
my $cases  = $json->decode(do { local $/; <$cases_fh> });
my $client = ReadCookiesClient->new(base_url => $base, token => $ENV{TOKEN});
my $ua     = LWP::UserAgent->new(timeout => 15);
my $fails  = 0;

sub raw_status {
    my ($path, $method, $auth) = @_;
    my $req = HTTP::Request->new(uc $method, $base . $path);
    $req->header("authorization", $auth) if defined $auth;
    $req->content("{}") if uc $method eq "POST";
    return $ua->request($req)->code;
}

sub substitute_up {
    my ($node) = @_;
    if (ref $node eq "HASH") { $_ = substitute_up($_) for values %$node; }
    elsif (ref $node eq "ARRAY") { $_ = substitute_up($_) for @$node; }
    elsif (defined $node) { $node =~ s/\@up/$up/g; }
    return $node;
}

for my $c (@{ $cases->{cases} }) {
    my $spec = substitute_up($c->{spec});
    my $exp  = $c->{expect} // {};
    my $kind = $c->{kind} // "";
    my $id   = $c->{id};
    my $ok   = 1;
    my $err  = "";
    eval {
        if ($kind eq "count") {
            my $r = $client->count($spec);
            $ok = 0 if $exp->{totalIsInteger} && !defined $r->{total};
        } else {
            $spec->{scrubSecrets} = \0 if $kind eq "scrub-off";
            my $r = $client->request($spec);
            $ok = 0 if defined $exp->{status} && ($r->{status} // -1) != $exp->{status};
            $ok = 0 if defined $exp->{redirectsGte} && scalar(@{ $r->{redirectChain} // [] }) < $exp->{redirectsGte};
            $ok = 0 if defined $exp->{redirects} && scalar(@{ $r->{redirectChain} // [] }) != $exp->{redirects};
            my $body = $r->{body} // "";
            if (defined $exp->{bodyContains}) {
                my $needle = $exp->{bodyContains};
                $needle =~ s/\@secret/$secret/g;
                $ok = 0 if index($body, $needle) < 0;
            }
            $ok = 0 if $exp->{bodyNotContains} && index($body, $secret) >= 0;
            $ok = 0 if defined $exp->{redactedGte} && ($r->{redactedOccurrences} // 0) < $exp->{redactedGte};
            $ok = 0 if defined $exp->{urlContains} && index($r->{url} // "", $exp->{urlContains}) < 0;
        }
        $ok = 0 if $c->{id} eq "protocol-401-no-token" && raw_status("/v1/request", "POST", undef) != 401;
        $ok = 0 if $c->{id} eq "protocol-401-bad-token" && raw_status("/v1/request", "POST", "Bearer wrong") != 401;
        1;
    } or do {
        $ok = 0;
        $err = $@ || "unknown error";
    };
    if ($ok) {
        print "PASS $id\n";
    } else {
        print "FAIL $id $err\n";
        $fails += 1;
    }
}
exit($fails ? 1 : 0);
