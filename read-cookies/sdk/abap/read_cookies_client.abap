" read-cookies SDK for ABAP (CL_HTTP_CLIENT — standard since 6.40).
" Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
CLASS read_cookies_client DEFINITION FINAL.
  PUBLIC SECTION.
    " Proxy an HTTP request with matching browser cookies injected server-side.
    CLASS-METHODS request IMPORTING iv_spec TYPE string RETURNING VALUE(rv_body) TYPE string.
    " Cookie counts only (never names/values).
    CLASS-METHODS count IMPORTING iv_spec TYPE string DEFAULT '{"browser":"chrome"}'
                        RETURNING VALUE(rv_body) TYPE string.
ENDCLASS.

CLASS read_cookies_client IMPLEMENTATION.
  METHOD post_helper.
    DATA lo_http TYPE REF TO if_http_client.
    cl_http_client=>create_by_url(
      EXPORTING iv_url = |http://127.0.0.1:7666{ iv_path }|
      IMPORTING client = lo_http ).
    lo_http->request->set_header_field( name = 'content-type'  value = 'application/json' ).
    lo_http->request->set_header_field( name = 'authorization' value = |Bearer { token( ) }| ).
    lo_http->request->set_cdata( iv_spec ).
    lo_http->send( ).
    lo_http->receive( ).
    rv_body = lo_http->response->get_cdata( ).
    lo_http->close( ).
  ENDMETHOD.
  METHOD request. rv_body = post_helper( iv_path = '/v1/request' iv_spec = iv_spec ). ENDMETHOD.
  METHOD count.   rv_body = post_helper( iv_path = '/v1/cookies/count' iv_spec = iv_spec ). ENDMETHOD.
  METHOD token.
    rv = |replace-with-token|." e.g. read from a secured table — never hardcode
  ENDMETHOD.
ENDCLASS.
