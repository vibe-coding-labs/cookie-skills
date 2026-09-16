note
    description: "read-cookies SDK for Eiffel (EXECUTION_ENVIRONMENT + system curl)."
    status: "See docs at read-cookies/docs/api.md"

class
    READ_COOKIES_CLIENT

inherit
    EXECUTION_ENVIRONMENT

create
    make

feature {NONE} -- Initialization

    make
        do
            -- Cookie counts only (never names/values).
            post ("/v1/cookies/count", "{""browser"":""chrome""}")
        end

feature -- Access

    base_url: STRING = "http://127.0.0.1:7666"

feature -- Operations

    request (spec_json: STRING)
            -- Proxy an HTTP request with matching browser cookies injected server-side.
        do
            post ("/v1/request", spec_json)
        end

    count (spec_json: STRING)
            -- Cookie counts only (never names/values).
        do
            post ("/v1/cookies/count", spec_json)
        end

feature {NONE} -- Implementation

    post (path, spec_json: STRING)
        local
            cmd: STRING
        do
            create cmd.make_from_string ("curl -s -X POST " + base_url + path +
                " -H 'content-type: application/json'" +
                " -H 'authorization: Bearer ' + token")
            system (cmd)
        end

    token: STRING
        do
            Result := get_environment ("READ_COOKIES_TOKEN")
            if Result = Void then
                Result := "cat " + get_environment ("HOME") + "/.read-cookies/token"
            end
        end

end
