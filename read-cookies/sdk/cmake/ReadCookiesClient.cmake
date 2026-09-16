# read-cookies SDK for CMake scripting mode (execute_process + curl).
# Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
#
#   cmake -DSPEC={"browser":"chrome"} -P ReadCookiesClient.cmake
if(NOT DEFINED BASE)
  set(BASE "http://127.0.0.1:7666")
endif()
if(NOT DEFINED ENDPOINT)
  set(ENDPOINT "/v1/cookies/count")   # also: /v1/request (cookies injected server-side)
endif()
if(NOT DEFINED SPEC)
  set(SPEC "{\"browser\":\"chrome\"}")
endif()

find_program(CURL_EXECUTABLE curl REQUIRED)
execute_process(
  COMMAND ${CURL_EXECUTABLE} -s -X POST "${BASE}${ENDPOINT}"
          -H "content-type: application/json"
          -H "authorization: Bearer ${TOKEN}"
          --data-binary "${SPEC}"
  RESULT_VARIABLE RC
  OUTPUT_VARIABLE OUT
)
message(STATUS "${OUT}")
if(NOT RC EQUAL 0)
  message(FATAL_ERROR "read-cookies request failed: ${RC}")
endif()
