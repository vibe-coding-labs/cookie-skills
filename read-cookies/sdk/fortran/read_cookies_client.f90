! read-cookies SDK for Fortran 2008 (execute_command_line + system curl).
! Daemon: node src/cli.ts serve — docs: read-cookies/docs/api.md
! Build & run: gfortran read_cookies_client.f90 -o rcc && ./rcc
program read_cookies_client
    implicit none
    character(len=4096) :: cmd
    integer :: stat

    ! Proxy an HTTP request with matching browser cookies injected server-side.
    write(cmd, '(a)') 'curl -s -X POST "http://127.0.0.1:7666/v1/request" ' // &
        '-H "content-type: application/json" ' // &
        '-H "authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)" ' // &
        '--data-binary ''{"url":"https://api.github.com/user"}'''
    call execute_command_line(cmd, wait=.true., exitstat=stat)

    ! Cookie counts only (never names/values).
    write(cmd, '(a)') 'curl -s -X POST "http://127.0.0.1:7666/v1/cookies/count" ' // &
        '-H "content-type: application/json" ' // &
        '-H "authorization: Bearer $(cat ~/.read-cookies/token 2>/dev/null)" ' // &
        '--data-binary ''{"browser":"chrome"}'''
    call execute_command_line(cmd, wait=.true., exitstat=stat)
end program read_cookies_client
